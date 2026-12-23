# 1. Jailbreak and install KOReader

**Keep the Kindle in Airplane Mode until you jailbreak it.** An automatic update can close the jailbreak.

## Find your method

1. On the Kindle: Settings > Device options > Device info. Note the firmware version and the first 8 characters of the serial number.
2. On your computer:

```bash
cd kindle-companion/dashboard && python3 scripts/pick_jailbreak.py --serial <first-8-characters> --firmware <version>
```

3. Follow the guide it links to on [kindlemodding.org](https://kindlemodding.org). If it finds no method, there is none yet for your Kindle. Stay in Airplane Mode and check again later.

Do not factory reset the Kindle to start over. It may update itself.

## Install KOReader

KOReader is a free reading app. Everything here runs inside it.

- **Firmware 5.16.3 and later:** in the Kindle's search bar type `;kpm update`, then `;kpm install koreader`.
- **Older firmware:** follow the Legacy guide on kindlemodding.org, then install KOReader from its [releases page](https://github.com/koreader/koreader/releases).

Open KOReader from your Library. Next: [set up the dashboard](2-dashboard.md).
