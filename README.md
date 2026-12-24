# My Quran App

A web app for reading, searching, reciting and memorising the Quran. It works in the browser and can be installed on Android. It can also be added to the Home Screen on iPhone and iPad (Safari, Share, Add to Home Screen) and installed on a computer in Chrome or Edge, though it has only been tested on Android.

**Open it:** https://thequranapp.github.io/

## What it does

- **Read:** all 114 surahs, word by word, with 8 Urdu (one in Roman Urdu) and 6 English translations, a word-by-word view with the meaning under each word, a 15-line Mushaf page view, page, hizb and ruku markers, auto-scroll, tafsir, tajwid colours for all rules or one at a time, bars that slide away on phones, 12 reciters, optional transliteration, dark and warm paper themes, seven colours, and buttons to jump to the start, end or any ayah
- **Listen:** lock screen and headphone controls, repeat a range, sleep timer, carry on to the next surah
- **Keep:** saved ayahs with private notes and tags, copy or share an ayah as text or a picture, a khatm plan, a list of juz
- **Search:** ask about a topic, by typing or by voice in English or Urdu, or find a word, every place it comes, and all words from the same Arabic root
- **Recite:** checks your recitation on your own device. Treat its warnings as prompts, not verdicts
- **Hifz:** a memorisation plan with daily revision, hands-free revision, a weak-word drill and warnings about similar ayahs
- **Daily and duas:** Al-Kahf for Friday, Ayat al-Kursi and other passages people read often, the Rabbana duas and the sajdah ayahs
- **Namaz:** how to pray, step by step, for the five daily prayers, Jumu'ah, witr and sunnah prayers, with the Arabic, how to say it, and English and Urdu meanings. Also rak'ahs, wudu, sajdah sahw and what breaks the prayer. Hanafi method, for men or women, alone or behind an imam
- **Learn Arabic:** the 500 most common words of the Quran, 5 to 10 a day, with sound, meanings, real ayahs and spaced revision
- **Prayer times and Qibla:** twelve methods, Hanafi or Shafi'i Asr, rules for short summer nights, a month timetable, and a Qibla compass that is calibrated before use, warns when it is unsteady and can be set by the sun. Today's times open from any section. No adhan or reminders
- **Masjids nearby:** a list of the nearest masjids with distance and directions, from OpenStreetMap, and a Google Maps search. The list is off until you turn it on
- **Offline file:** Settings can make one HTML file with the text, translations and tafsirs, about 30 to 60 MB and without sound, for your own use. Please don't share it

Short tips show what each button does the first time a section opens, then disappear. Settings can turn them off or show them again.

## Text and sources

The Arabic is the King Fahd Complex text in the reading of Hafs from Asim, supplied by Quran.com. Each surah, and the copy used for search results, is checked against a stored fingerprint before it is shown. Full credits are in the app under Settings, Sources.

Arabic roots come from the [Quranic Arabic Corpus](https://corpus.quran.com) 0.4, copyright 2011 Kais Dukes, GNU General Public License, downloaded unchanged from jsDelivr when first used. The Learn Arabic word list is counted from the same file, on your device.

The words of the prayer outside the Quran were compared with hadith collections on sunnah.com, and the steps with published Hanafi guides. Each source is listed in the app under Namaz, Good to know.

The Namaz guide, topic list, key ayahs and tajwid guide were written for this app and have not been reviewed by a scholar.

Prayer times are worked out on the device from the sun's position. Follow your mosque if its times differ. Magnetic north is corrected with the World Magnetic Model 2025 (NOAA and the British Geological Survey, public domain).

Nearby masjids are © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), under the Open Database Licence. Some may be missing or out of date.

## Privacy

No accounts, adverts or trackers. Your exact location, saved ayahs, notes, the Hifz and khatm plans, Learn Arabic progress, typed searches and recitation stay on your device. A backup file you save holds your settings, saved ayahs, notes, Hifz, khatm and Learn Arabic progress, and your place for prayer times. If you turn on the list of nearby masjids, your place, rounded to about 1 km, is sent to a free map service: [Private.coffee](https://overpass.private.coffee/), or [ovp.dresel.systems](https://ovp.dresel.systems/en/) if it is busy. Google sees a masjid search or directions only when you tap a Google Maps button. Voice search uses the browser's own speech recognition, which usually sends the recording to the browser's maker, such as Google. Send feedback opens your own email app with the app version, screen size and phone and browser type filled in, and nothing is sent until you send it.

## Files

| File | Purpose |
|---|---|
| `index.html` | The whole app |
| `manifest.json`, `sw.js`, `icon-*.png` | Let it be installed and opened without internet. Only surahs already opened or saved are available offline |

The Send feedback button in Settings, About uses the address in the `feedback-to` line near the top of `index.html`. Anyone can read that address in the file. Leave it empty to hide the button.

Please don't add Hifz backups or the offline file to this repository.

Developed by Rao Abdur Rehman.
