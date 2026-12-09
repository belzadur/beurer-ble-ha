# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 codo70. Scale protocols based on openScale (C) olie.xdev, GPL-3.0-or-later.
"""Sync session for the Beurer PO 60 pulse oximeter.

The PO 60 has no standard profile. Protocol after the MIT licensed reader by
Shreyan1 (github.com/Shreyan1/Beurer-PO60-PulseOximeter-Bluetooth-Integration):
subscribe to 0xFF02, write 0x90 0x05 0x15 and, half a second later,
0x99 0x00 0x19 to 0xFF01. The oximeter then sends its stored measurements. A
record starts with 0xE9: end time in bytes 8-13 (year since 2000, month, day,
hour, minute, second), SpO2 max/min/average in bytes 17-19 and pulse
max/min/average in the three bytes after that (in the same notification or at
the start of the next one). All value bytes are masked with 0x7F.

The device has no user memory: every record belongs to device person "1".
"""

from __future__ import annotations

import asyncio
from datetime import tzinfo
import logging

from bleak import BleakClient

from .gatt import BaseSession, ScaleDisconnected, to_epoch, uuid16

_LOGGER = logging.getLogger(__name__)

CHR_WRITE = uuid16(0xFF01)
CHR_NOTIFY = uuid16(0xFF02)
CMD_START = bytes([0x90, 0x05, 0x15])
CMD_READ = bytes([0x99, 0x00, 0x19])
RECORD_START = 0xE9

SPO2_RANGE = (50, 100)
PULSE_RANGE = (25, 250)


def _in(value: int, rng: tuple[int, int]) -> int | None:
    return value if rng[0] <= value <= rng[1] else None


def parse_record(data: bytes, tz: tzinfo | None) -> dict | None:
    """Parse one record (0xE9 ...). Returns None if it is not a usable measurement."""
    if len(data) < 20 or data[0] != RECORD_START:
        return None
    t = data[8:14]
    dt = (
        2000 + (t[0] & 0x7F),
        t[1] & 0x0F,
        t[2] & 0x1F,
        t[3] & 0x1F,
        t[4] & 0x3F,
        t[5] & 0x3F,
    )
    spo2_max, spo2_min, spo2 = (_in(b & 0x7F, SPO2_RANGE) for b in data[17:20])
    if spo2 is None:
        return None
    values = {
        "device_ts": to_epoch(dt, tz),
        "spo2": spo2,
        "spo2_min": spo2_min,
        "spo2_max": spo2_max,
    }
    if len(data) >= 23:
        pr_max, pr_min, pr = (_in(b & 0x7F, PULSE_RANGE) for b in data[20:23])
        values.update(pulse_ox=pr, pulse_ox_min=pr_min, pulse_ox_max=pr_max)
    return values


def split_records(chunks: list[bytes]) -> list[bytes]:
    """Join notifications into records: each record begins with 0xE9."""
    records: list[bytearray] = []
    for chunk in chunks:
        if chunk and chunk[0] == RECORD_START:
            records.append(bytearray(chunk))
        elif records:
            records[-1].extend(chunk)
    return [bytes(r) for r in records]


class PO60Session(BaseSession):
    """Download stored measurements from a PO 60."""

    def __init__(self, client: BleakClient, tz: tzinfo | None) -> None:
        """Initialise."""
        super().__init__(client, tz)
        self._chunks: list[bytes] = []

    def _find_any(self, char_uuid: str):
        for svc in self._client.services:
            for char in svc.characteristics:
                if char.uuid.lower() == char_uuid:
                    return char
        return None

    async def _handle(self, tag: str, data: bytes) -> None:
        if tag == "ox":
            self._chunks.append(data)

    async def run(self, listen_time: float) -> None:
        """Run the sync."""
        write = self._find_any(CHR_WRITE)
        notify = self._find_any(CHR_NOTIFY)
        self._log_services()
        if write is None or notify is None:
            raise ScaleDisconnected("PO 60 characteristics 0xFF01/0xFF02 not found")
        await self._notify_with_pairing(notify, "ox")
        self.connected_ok = True
        response = "write" in write.properties
        try:
            await self._client.write_gatt_char(write, CMD_START, response=response)
            await asyncio.sleep(0.5)
            await self._client.write_gatt_char(write, CMD_READ, response=response)
            await self._drain(self._handle, idle=5, total=60)
        except ScaleDisconnected:
            _LOGGER.debug("PO 60 disconnected after sending")
        finally:
            self._collect()

    def _collect(self) -> None:
        for record in split_records(self._chunks):
            values = parse_record(record, self._tz)
            if values is None:
                _LOGGER.debug("PO 60: record not understood: %s", record.hex(" "))
                continue
            self.persons.setdefault("1", "Benutzer 1")
            self.measurements.setdefault("1", []).append(values)
        if self._chunks and not self.measurements:
            _LOGGER.warning(
                "PO 60 sent %d notifications but no measurement could be read; "
                "turn on debug logging for beurer_ble to see them",
                len(self._chunks),
            )
