# Beurer BLE HA

<img src="custom_components/beurer_ble/brand/logo@2x.png" alt="Beurer BLE" width="420">

[![HACS Custom](https://img.shields.io/badge/HACS-Custom-41BDF5.svg)](https://hacs.xyz/docs/faq/custom_repositories)

**Deutsch** · [English below](#english)

Home-Assistant-Integration für **Bluetooth-Waagen und Blutdruckmessgeräte von Beurer und Sanitas**. Sie spricht direkt per Bluetooth mit den Geräten, über den Bluetooth-Adapter von HA oder über ESPHome-Bluetooth-Proxys. Es braucht keine Cloud, keine App und keine eigene ESP-Firmware.

Die Waagen-Protokolle folgen den nachgebauten Umsetzungen von [openScale](https://github.com/oliexdev/openScale). Blutdruckmessgeräte nutzen das Standard-Bluetooth-Profil für Blutdruck.

> **Status:** Version 1.0. Mit echten Geräten getestet: **Beurer BF700** (Benutzer anlegen, Referenzmessung, Körperanalyse) und **Beurer BM 85** (zwei Benutzer, gespeicherte Messungen). Die übrigen Geräte sind nach openScale umgesetzt und nur gegen nachgebaute Geräte getestet – Rückmeldungen willkommen.

## Unterstützte Geräte

| Familie | Geräte | Hinweis |
|---|---|---|
| Beurer/Sanitas-Protokoll | BF700, BF710, BF800, Runtastic Libra, Sanitas SBF70, SilverCrest SBF75, Crane | Benutzer und gespeicherte Messungen werden ohne Code gelesen. Benutzer lassen sich aus HA anlegen. |
| Standard-Waagenprofil | BF105, BF720, BF915, BF950, BF500, BF600, BF850, BF1000 (Grundwerte), Sanitas SBF72, SBF73, SBF76, SBF77 | Gespeicherte Daten brauchen pro Person einen **Freigabecode** (siehe unten). |
| Blutdruck | **BM 85 (mit echtem Gerät getestet)** und andere Beurer BM/BC mit Bluetooth, dazu jedes Gerät mit dem Standard-Blutdruckdienst (0x1810) | Liest alle gespeicherten Messungen. Die vertauschten Puls-Bytes des BM 85 werden berücksichtigt. |
| Pulsoximeter | **PO 60** (Protokoll nach dem MIT-lizenzierten Leser von [Shreyan1](https://github.com/Shreyan1/Beurer-PO60-PulseOximeter-Bluetooth-Integration), mit echtem Gerät getestet; Abruf weiterer Speicherseiten noch ungeprüft) | Liest die gespeicherten Messungen: Sauerstoffsättigung (Durchschnitt, niedrigster, höchster Wert) und Puls. Kein Benutzerspeicher: alle Messungen gehören zu „Benutzer 1“, der sich vor der ersten Übertragung einer Person zuordnen lässt. Übertragen: Gerät aus, Ein-Taste etwa 5 s halten („SYNC“). Löschen einzelner Messungen: Dienst `beurer_ble.delete_oximeter_reading`, Karte `custom:beurer-ble-ox-card`. |

Nicht unterstützt sind die BF450 (abweichendes Datenformat) und die Segmentwerte der BF1000.

## Installation

- **Marketplace / HACS:** Dieses Repository als benutzerdefiniertes Repository hinzufügen (Kategorie *Integration*) und installieren.
- **Manuell:** `custom_components/beurer_ble` nach `/config/custom_components/` kopieren.

Danach Home Assistant neu starten, auf die Waage steigen bzw. eine Messung machen und das gefundene Gerät unter *Einstellungen → Geräte & Dienste* bestätigen.

## So funktioniert es

Sobald ein Gerät aufwacht, weil jemand auf die Waage steigt oder eine Blutdruckmessung fertig ist, sendet es per Bluetooth, und Home Assistant verbindet sich.

- **Waagen:** Die Integration stellt die Uhr, liest Batterie und Benutzerliste und holt die gespeicherten Messungen. Danach bleibt sie 30 s verbunden, falls noch gewogen wird, holt noch einmal ab und trennt.
- **Blutdruckmessgeräte:** Die Integration empfängt alle gespeicherten Messungen. Das Gerät trennt danach von selbst.
- **Am Gerät wird nichts gelöscht.** Die Beurer-App HealthManager funktioniert weiter.
- **Zwischen zwei Abrufen** wartet die Integration mindestens 90 s. Scheitert der Verbindungsaufbau, versucht sie es schon nach 5 s wieder, solange das Gerät sendet, und schreibt eine Warnung ins Log. Verbindet sie oft nicht, steht kein Bluetooth-Proxy nah genug am Gerät. Mit Home Assistant ab 2026.6 fragt sie auch dann erneut, wenn das Gerät immer dasselbe Signal sendet (sonst meldet HA dieses erst wieder, nachdem das Gerät einige Minuten still war).

## Entitäten

Sensoren entstehen pro Person (Benutzer auf der Waage bzw. Speicher am Blutdruckgerät), sobald diese Person einen Wert hat. Sie heißen nach der Person, z. B. `COD Gewicht` oder `Benutzer 1 Blutdruck systolisch`.

- **Waagen:**
  - Gewicht, Körperfett, Körperwasser, Muskelanteil
  - Knochenmasse, Muskelmasse, fettfreie Masse (wenn das Modell sie liefert)
  - BMI, Grundumsatz und Gesamtumsatz (wenn das Modell sie liefert, z. B. BF700)
  - Impedanz (Diagnose)
  - letzte Wiegung
- **Blutdruckmessgeräte:**
  - Blutdruck systolisch und diastolisch
  - Puls
  - Mitteldruck (standardmäßig deaktiviert)
  - letzte Blutdruckmessung
  - Beim systolischen Wert stehen als Attribute zusätzlich unregelmäßiger Puls, Bewegung und Manschettensitz.
- **Jedes Gerät:** Batteriestand (Diagnose).

Jede neue Messung löst außerdem das Ereignis `beurer_ble_measurement` mit allen Werten und der zugeordneten `ha_person` aus. Das eignet sich für Automationen oder um mehrere auf einmal übertragene Messungen zu protokollieren, z. B. den Blutdruckverlauf.

## Dashboard-Karte

Die Integration bringt eine eigene Karte mit: *Dashboard bearbeiten → Karte hinzufügen → „Beurer BLE“* und die Person auswählen. In YAML:

```yaml
type: custom:beurer-ble-card
person: person.christoph   # optional, sonst die erste zugeordnete Person
days: 90                   # Verlauf: 30, 90 oder 365 Tage
show: scale                # optional: scale (Waage) oder blood_pressure (Blutdruck), leer = alles
```

Mit `show` lässt sich je eine eigene Karte für die Waage und für den Blutdruck anlegen.

- **Kacheln** mit den aktuellen Werten: Gewicht (mit Änderung zur letzten Wiegung), Körperfett, Wasser, Muskeln, Knochen, BMI, Grund- und Gesamtumsatz, Blutdruck und Puls. Es erscheint nur, was es für die Person gibt.
- **Verlauf:** Eine Kachel antippen zeigt ihren Verlauf (beim Blutdruck systolisch und diastolisch). Oben lässt sich der Zeitraum umschalten. Mit der Maus über einen Punkt fahren (oder ihn antippen) zeigt Datum und Wert. Doppelt antippen öffnet den Detail-Dialog.

### Statistik-Karte

*Karte hinzufügen → „Beurer BLE Statistik“* zeigt die letzten Messungen einer Person als Tabelle, je eine für Gewicht und Blutdruck:

```yaml
type: custom:beurer-ble-stats-card
person: person.christoph   # optional
show: blood_pressure       # optional: scale oder blood_pressure, leer = beides
count: 10                  # Anzahl der letzten Messungen
```

Oben lässt sich die Anzahl umschalten (10, 30, 100). **CSV** lädt die Tabelle herunter (auf Deutsch mit `;` und Dezimalkomma, öffnet sich direkt in Excel). **PDF** öffnet den Druckdialog des Browsers, dort „Als PDF speichern“ wählen. Die Messwerte speichert die Integration selbst, unabhängig vom Recorder, der nur 10 Tage aufhebt. Wie lange, steht unter *Einstellungen → Geräte & Dienste → Beurer BLE → Konfigurieren* bei „Messwerte aufbewahren“ (Tage, 0 = unbegrenzt, Standard). Ältere Messungen aus der Zeit vor Version 1.0.4 kommen aus dem Recorder, soweit er sie noch hat. Das Diagramm der anderen Karte nutzt denselben Speicher, damit ist auch der Zeitraum „1 Jahr“ vollständig.

## Messwerte Personen in Home Assistant zuordnen

Unter *Einstellungen → Geräte & Dienste → Beurer BLE → Konfigurieren* erscheint jede Person, die auf dem Gerät gefunden wurde, z. B. `COD [101]` oder `Benutzer 1 [1]`. Jeder lässt sich eine HA-Person (`person.…`) zuordnen.

**Was die Zuordnung bewirkt:**
- Jede HA-Person bekommt ein eigenes Gerät mit ihrem Namen, z. B. „Christoph“. Waage und Blutdruckgerät legen ihre Sensoren dort ab, etwa `sensor.christoph_gewicht` und `sensor.christoph_blutdruck_systolisch`.
- Bei einer geänderten Zuordnung legt die Integration neue Entitäten an und entfernt die alten. Deren Verlauf bleibt in der Datenbank, hängt aber nicht mehr an der Person.
- Der Batteriestand bleibt beim Gerät selbst.

**Nicht zugeordnet = Gast:** Jede Person auf einem Gerät, die keiner HA-Person zugeordnet ist (z. B. Benutzer 2 am Blutdruckgerät oder ein weiterer Benutzer auf der Waage), erscheint als **Gast**. Die Zuordnung lässt sich jederzeit nachholen.

**Gast-Wiegungen nach Gewicht zuordnen** (Waagen, standardmäßig an): Erkennt die Waage niemanden und meldet einen Gast, bekommt die Wiegung die Person, deren letztes Gewicht höchstens 3 kg abweicht. Der nächste Kandidat muss mindestens 2 kg weiter weg liegen, sonst bleibt es eine Gast-Wiegung.

Wer gemessen hat, entscheidet weiterhin das Gerät. Home Assistant übersetzt nur dessen Benutzer in eine HA-Person. Wer am Blutdruckgerät den falschen Speicher wählt, landet also auch in HA bei der falschen Person.

## Benutzer auf der Waage aus Home Assistant anlegen (BF700-Familie)

Nach einem Zurücksetzen hat die Waage keine Benutzer mehr. Dann die Aktion **„Benutzer auf Waage anlegen“** (`beurer_ble.create_scale_user`, unter *Entwicklerwerkzeuge → Aktionen*) aufrufen mit:
- der Waage
- dem Kürzel (bis 3 Zeichen)
- Geburtsdatum, Größe, Geschlecht und Aktivität (1–5)
- optional einer HA-Person

Danach auf die Waage steigen. Beim nächsten Verbinden legt die Integration den Benutzer an und ordnet ihn, falls angegeben, gleich der HA-Person zu.

Einen neuen Benutzer erkennt die Waage erst nach einer **Referenzmessung**. Solange die fehlt, fordert die Integration sie bei jeder Verbindung an und wartet bis zu 2 Minuten:
1. Draufsteigen, wiegen lassen und absteigen.
2. Wenn die Waage dazu auffordert, barfuß wieder draufsteigen und stehen bleiben, bis Fett, Wasser und Muskeln angezeigt werden.

Wiegungen ohne bekannten Benutzer, z. B. auf einer leeren Waage, werden als Gast-Wiegung gespeichert.

Die Referenzmessung fordert die Integration nur für Benutzer an, die einer HA-Person zugeordnet sind (oder gerade aus HA angelegt wurden).

### Benutzer von der Waage löschen

Einen überflüssigen Benutzer entfernt die Aktion **„Benutzer von Waage löschen“** (`beurer_ble.delete_scale_user`) mit der Waage und dem Kürzel (z. B. `JOH`) oder der Benutzernummer (z. B. `102`). Danach kurz auf die Waage steigen, damit sie sich verbindet. Die Messwerte in HA bleiben erhalten.

## Freigabecodes (nur Standard-Waagen)

Diese Waagen geben gespeicherte Daten einer Person nur nach einem vierstelligen Freigabecode heraus. Den Code hat die App festgelegt, die die Person auf der Waage angelegt hat.

Die Codes unter *Einstellungen → Geräte & Dienste → Beurer BLE → Konfigurieren* als `Platz:Code` eintragen, z. B. `1:1234, 2:5678`. Die Platznummern stehen nach der ersten Verbindung im Debug-Log.

Ohne Code kommen nur die Messungen an, die gemacht werden, während Home Assistant verbunden ist.

## Hinweise

- Die Geräte erlauben immer nur **eine** Verbindung. HealthManager auf dem Handy schließen, sonst schnappt es sich das Gerät zuerst.
- Manche Geräte verlangen eine Kopplung. Verlangt ein Gerät Verschlüsselung, versucht die Integration einmal selbst zu koppeln.
- Debug-Log einschalten:
  ```yaml
  logger:
    logs:
      custom_components.beurer_ble: debug
  ```

## Tests

```bash
python3 tests/test_session.py custom_components/beurer_ble
```

Testet alle Gerätefamilien gegen nachgebaute Geräte. Braucht weder Home Assistant noch bleak.

## Lizenz

**GPL-3.0-or-later** (siehe [LICENSE](LICENSE)). Copyright © 2026 codo70.

Die Protokoll-Umsetzung für die Waagen orientiert sich eng an [openScale](https://github.com/oliexdev/openScale) (© olie.xdev, GPL-3.0-or-later). Deshalb steht diese Integration unter derselben Lizenz: Sie darf frei genutzt, verändert und weitergegeben werden; veränderte Versionen müssen wieder unter der GPL mit Quellcode weitergegeben werden.

---

## English

Home Assistant custom integration for **Beurer / Sanitas Bluetooth scales and blood pressure monitors**. It talks to the devices directly over Bluetooth, through the local adapter or ESPHome Bluetooth proxies. It needs no cloud, no app and no ESP firmware of its own.

The scale protocols follow the reverse-engineered implementations in [openScale](https://github.com/oliexdev/openScale). Blood pressure monitors use the standard Bluetooth Blood Pressure profile.

> **Status:** Version 1.0. Tested with real devices: **Beurer BF700** (creating users, reference measurement, body analysis) and **Beurer BM 85** (two users, stored readings). The other devices follow openScale and are tested against simulated devices only – feedback welcome.

## Supported devices

| Family | Devices | Notes |
|---|---|---|
| Beurer/Sanitas protocol | BF700, BF710, BF800, Runtastic Libra, Sanitas SBF70, SilverCrest SBF75, Crane | Users and stored measurements are read without any code. |
| Standard scale profile | BF105, BF720, BF915, BF950, BF500, BF600, BF850, BF1000 (basic values), Sanitas SBF72, SBF73, SBF76, SBF77 | Stored data needs a **consent code** per user (see below). |
| Blood pressure | **BM 85 (tested with a real device)** and other Beurer BM/BC monitors with Bluetooth, plus any monitor with the standard Blood Pressure service (0x1810) | Reads all stored readings. Handles the BM 85's swapped pulse bytes. |
| Pulse oximeter | **PO 60** (protocol after the MIT licensed reader by [Shreyan1](https://github.com/Shreyan1/Beurer-PO60-PulseOximeter-Bluetooth-Integration), tested with a real device; fetching further memory pages not yet verified) | Reads the stored measurements: SpO2 (average, lowest, highest) and pulse. No user memory: all readings belong to "user 1", which can be mapped to a person before the first transfer. Transfer: with the device off, hold the power button for about 5 s ("SYNC"). Delete single readings: service `beurer_ble.delete_oximeter_reading`, card `custom:beurer-ble-ox-card`. |

Not supported: BF450 (non-standard data layout) and the BF1000 segment values.

## How it works

When a device wakes up (you step on the scale or finish a blood pressure reading), it advertises and Home Assistant connects.

- **Scales:** the integration sets the clock, reads the battery and the user list, and downloads the stored measurements. It then listens for 30 s in case a weighing is still running, fetches once more and disconnects.
- **Blood pressure monitors:** the integration receives all stored readings. The monitor then disconnects on its own.
- **Nothing is deleted on the device,** so the Beurer HealthManager app keeps working.
- **Between syncs** the integration waits at least 90 s. If connecting fails it tries again after 5 s while the device advertises, and logs a warning. Frequent failures mean no Bluetooth proxy is close enough to the device. With Home Assistant 2026.6 or later it also retries while the device keeps sending the same advertisement (otherwise HA reports it again only after the device was silent for some minutes).

## Entities

Sensors are created per person (scale user or monitor memory) as soon as that person has a value. Each sensor is named after the person, for example `COD Gewicht` or `Benutzer 1 Systolisch`.

- **Scales:**
  - weight, body fat, body water and muscle share
  - bone mass, muscle mass and fat-free mass (on models that report them)
  - BMI, BMR and AMR (on models that report them, e.g. the BF700)
  - impedance (diagnostic)
  - last measurement
- **Blood pressure monitors:**
  - systolic and diastolic pressure
  - pulse
  - mean arterial pressure (disabled by default)
  - last measurement
  - The systolic sensor's attributes also show irregular pulse, body movement and cuff fit.
- **Every device:** a battery sensor (diagnostic).

Every new measurement also fires the event `beurer_ble_measurement` with all its values and the mapped `ha_person`. Use it in automations, or to log readings that arrive several at a time, for example blood pressure history.

## Dashboard card

The integration ships its own card: *Edit dashboard → Add card → "Beurer BLE"* and pick the person. In YAML:

```yaml
type: custom:beurer-ble-card
person: person.john   # optional, defaults to the first mapped person
days: 90              # history: 30, 90 or 365 days
show: scale           # optional: scale or blood_pressure, empty = everything
```

Use `show` for one card per category (scale, blood pressure).

- **Tiles** with the latest values: weight (with the change since the last weighing), body fat, water, muscle, bone, BMI, BMR, AMR, blood pressure and pulse. Only what exists for the person is shown.
- **History:** tap a tile to chart it (systolic and diastolic for blood pressure). Switch the range at the top. Hover over a point (or tap it) to see its date and value. Double-tap opens the more-info dialog.

### Statistics card

*Add card → "Beurer BLE Statistik"* lists a person's last readings as a table, one for weight and one for blood pressure:

```yaml
type: custom:beurer-ble-stats-card
person: person.john    # optional
show: blood_pressure   # optional: scale or blood_pressure, empty = both
count: 10              # number of last readings
```

Switch the count at the top (10, 30, 100). **CSV** downloads the table. **PDF** opens the browser's print dialog; choose "Save as PDF". The integration stores the readings itself, independent of the recorder (which keeps only 10 days). Set how long under *Settings → Devices & services → Beurer BLE → Configure*, "Keep readings" (days, 0 = forever, the default). Readings from before version 1.0.4 come from the recorder as far as it still has them. The chart of the other card uses the same store, so the "1 year" range is complete too.

## Assigning measurements to Home Assistant persons

Under *Settings → Devices & services → Beurer BLE → Configure* every person found on the device appears, for example `COD [1]` or `Benutzer 1 [1]`. Pick an HA `person` for each one.

**Effects of a mapping:**
- Each HA person gets a device of their own, named after the person, for example "Christoph". The scale and the blood pressure monitor both put their sensors there, such as `sensor.christoph_gewicht` and `sensor.christoph_blutdruck_systolisch`.
- When you change a mapping, the integration creates new entities and removes the old ones. The old ones' history stays in the recorder but is no longer linked.
- The battery sensor stays on the physical device.

**Unassigned = guest:** every person on a device without an HA person (e.g. user 2 on the monitor, another scale user) is shown as the **guest**. You can map them later at any time.

**Assigning guest weighings by weight** (scales, on by default): the scale may not recognise a user and report a guest. The integration then gives the weighing to the person whose last weight is within 3 kg. The next candidate must be at least 2 kg further away, otherwise the weighing stays a guest weighing.

The device still decides who measured. Home Assistant only translates its user into an HA person, so choosing the wrong memory on the monitor still files the reading under the wrong person.

## Creating a user on the scale from Home Assistant (BF700 family)

After a reset the scale has no users. Call the action **`beurer_ble.create_scale_user`** (*Developer tools → Actions*) with:
- the scale
- initials (up to 3 characters)
- birthday, height, gender and activity
- optionally an HA person

Then step on the scale. The integration creates the user at the next connection and, if a person was given, maps the user to that HA person.

The scale only recognises a new user after a **reference measurement**. Until it has one, the integration requests it at every connection and waits up to 2 minutes:
1. Step on, get weighed and step off.
2. When the scale asks for it, step on again barefoot and stay until fat, water and muscle are shown.

Weighings without a known user (for example on an empty scale) are kept as a guest weighing.

The reference measurement is only requested for users that are mapped to an HA person (or were just created from HA).

### Deleting a user from the scale

The action **`beurer_ble.delete_scale_user`** removes a user, given the scale and the initials (e.g. `JOH`) or the user number (e.g. `102`). Step on the scale briefly afterwards so it connects. Measurements already in HA are kept.

## Consent codes (standard-profile scales only)

These scales release stored data for a user only after a 4-digit consent code. The app that created the user on the scale chose that code.

Enter the codes under *Settings → Devices & services → Beurer BLE → Configure* as `slot:code`, for example `1:1234, 2:5678`. The slot numbers appear in the debug log after the first connection.

Without a code you still get the measurements taken while Home Assistant is connected.

## Installation

- **Marketplace / HACS:** add this repository as a custom repository (category *Integration*).
- **Manual:** copy `custom_components/beurer_ble` to `/config/custom_components/`.

Then restart Home Assistant, wake the device and confirm it under *Settings → Devices & services*.

## Notes

- Devices accept only **one** connection at a time. Close HealthManager on your phone, otherwise it may grab the device first.
- Some devices require pairing. The integration tries to pair once on its own if the device demands encryption.
- Debug logging:
  ```yaml
  logger:
    logs:
      custom_components.beurer_ble: debug
  ```

## Tests

```bash
python3 tests/test_session.py custom_components/beurer_ble
```

This runs every family against fake devices. It needs neither Home Assistant nor bleak.

## License

**GPL-3.0-or-later** (see [LICENSE](LICENSE)). Copyright © 2026 codo70.

The scale protocol implementation closely follows [openScale](https://github.com/oliexdev/openScale) (© olie.xdev, GPL-3.0-or-later), so this integration uses the same license: you may use, modify and share it freely; modified versions must again be shared under the GPL with source code.
