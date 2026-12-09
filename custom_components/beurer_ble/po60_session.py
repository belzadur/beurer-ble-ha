# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 codo70. Scale protocols based on openScale (C) olie.xdev, GPL-3.0-or-later.
"""Sync session for the Beurer PO 60 pulse oximeter.

The PO 60 has no standard profile. Commands after the MIT licensed reader by
Shreyan1 (github.com/Shreyan1/Beurer-PO60-PulseOximeter-Bluetooth-Integration):
subscribe to 0xFF02, write 0x90 0x05 0x15 and, half a second later,
0x99 0x00 0x19 to 0xFF01.

Framing as captured from a real PO 60 (09.12.2026): the device answers with a
byte stream that ignores notification borders. Every frame starts with a byte
that has the high bit set; all following bytes have it clear; the last byte is
the checksum (sum of the bytes before it & 0x7F). Commands follow the same rule.

  0xE0: info frame, e.g. e0 05 17 00 17 00 13 (meaning of the payload unknown).
  0xE9: one stored measurement, 24 bytes: index, start time (6), end time (6),
        duration (3), SpO2 max/min/average, pulse max/min/average, checksum.
        Time bytes: year since 2000, month, day, hour, minute, second.

Paging, as captured from the same device: the info frame's payload holds the
number of stored measurements twice (05 18 00 18 00 = 24). 0x99 0x00 returns
the first 10 measurements, 0x99 0x01 the next 10; 0x99 0x02 only repeated the
previous page. So the session sends 0x99 0x00 once and then 0x99 0x01 until it
has as many measurements as announced or a page brings nothing new.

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
RECORD_START = 0xE9
RECORD_LEN = 24
MAX_PAGES = 12


def command(code: int, *args: int) -> bytes:
    """Command frame: code, arguments, checksum (sum & 0x7F)."""
    body = bytes([code, *args])
    return body + bytes([sum(body) & 0x7F])


CMD_START = command(0x90, 0x05)
CMD_READ = command(0x99, 0x00)

SPO2_RANGE = (50, 100)
PULSE_RANGE = (25, 250)


def _in(value: int, rng: tuple[int, int]) -> int | None:
    return value if rng[0] <= value <= rng[1] else None


def parse_record(data: bytes, tz: tzinfo | None) -> dict | None:
    """Parse one 0xE9 frame. Returns None if it is not a usable measurement."""
    if len(data) < 23 or data[0] != RECORD_START:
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
    pr_max, pr_min, pr = (_in(b & 0x7F, PULSE_RANGE) for b in data[20:23])
    return {
        "device_ts": to_epoch(dt, tz),
        "spo2": spo2,
        "spo2_min": spo2_min,
        "spo2_max": spo2_max,
        "pulse_ox": pr,
        "pulse_ox_min": pr_min,
        "pulse_ox_max": pr_max,
    }


def split_frames(chunks: list[bytes]) -> tuple[list[bytes], list[bytes]]:
    """Cut the notification stream into frames.

    Returns (frames with a valid checksum, rejected byte runs).
    """
    stream = b"".join(chunks)
    frames: list[bytes] = []
    rejected: list[bytes] = []
    start = None
    for i, byte in enumerate(stream + b"\x80"):
        if byte & 0x80:
            if start is not None:
                frame = stream[start:i]
                if len(frame) >= 2 and sum(frame[:-1]) & 0x7F == frame[-1]:
                    frames.append(frame)
                else:
                    rejected.append(frame)
            elif i:
                rejected.append(stream[:i])
            start = i
    return frames, rejected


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
        seen: set[bytes] = set()
        try:
            await self._client.write_gatt_char(write, CMD_START, response=response)
            await asyncio.sleep(0.5)
            for page in range(MAX_PAGES):
                before = len(seen)
                await self._client.write_gatt_char(
                    write, command(0x99, 0 if page == 0 else 1), response=response
                )
                await self._drain(self._handle, idle=5, total=60)
                seen.update(
                    f for f in split_frames(self._chunks)[0] if f[0] == RECORD_START
                )
                _LOGGER.debug(
                    "PO 60 page %d: %d new measurement(s)", page, len(seen) - before
                )
                total = self._announced()
                if len(seen) == before or (total is not None and len(seen) >= total):
                    break
        except ScaleDisconnected:
            _LOGGER.debug("PO 60 disconnected after sending")
        finally:
            self._collect()

    def _announced(self) -> int | None:
        """Number of stored measurements from the info frame (0xE0), if seen."""
        for frame in split_frames(self._chunks)[0]:
            if frame[0] == 0xE0 and len(frame) >= 5:
                return frame[2] | (frame[3] << 7)
        return None

    def _collect(self) -> None:
        frames, rejected = split_frames(self._chunks)
        for run in rejected:
            _LOGGER.debug("PO 60: bytes not understood: %s", run.hex(" "))
        seen: set[bytes] = set()
        for frame in frames:
            if frame[0] != RECORD_START:
                _LOGGER.debug("PO 60 frame: %s", frame.hex(" "))
                continue
            if frame in seen:
                continue
            seen.add(frame)
            values = parse_record(frame, self._tz)
            if values is None:
                _LOGGER.debug("PO 60: record not understood: %s", frame.hex(" "))
                continue
            self.persons.setdefault("1", "Benutzer 1")
            self.measurements.setdefault("1", []).append(values)
        if self._chunks and not self.measurements:
            _LOGGER.warning(
                "PO 60 sent %d notifications but no measurement could be read; "
                "turn on debug logging for beurer_ble to see them",
                len(self._chunks),
            )
