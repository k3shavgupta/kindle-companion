# 2. Set up the dashboard

## On your computer

```bash
cd kindle-companion/dashboard && python3 scripts/start_server.py
```

It installs Pillow if needed, makes your keys and keeps the server running in the background. It prints a **studio** link. Keep that link private: it opens your settings.

The computer must stay awake. On Linux, run this once so the server also runs when you are logged out:

```bash
loginctl enable-linger
```

## On the Kindle, once

1. In KOReader, tap the top of the screen, then the gear, then **Network**. Turn Wi-Fi on.
2. Open **SSH server**. Tick **Login without password**, then start the server. A popup shows the Kindle's IP address.

## Connect them

```bash
python3 scripts/setup_kindle.py install --ip <kindle-ip>
```

`"kindle_can_reach_server": true` means it worked. On the Kindle: top edge > ☰ > Exit > **Restart KOReader**. The dashboard starts by itself.

**Then lock SSH**, in the same menu:

1. Tap **SSH server** to stop it. The options are greyed out while it runs.
2. Tick **Login with key only**. This turns off login without a password.
3. Tick **Start SSH server with KOReader**, then start the server again.

## Make it yours

Open the studio link. Choose up to 8 screens and their order, then set your city, habits and calendars.

![Kindle Studio, with a preview of each screen, tick boxes and arrows](img/studio-screens.png)

- **Calendar:** paste a secret iCal address. In Google Calendar: Settings > your calendar > Integrate calendar.
- **Air quality:** works for Indian cities only. Weather works everywhere.

To see the link again:

```bash
python3 scripts/start_server.py --info
```

## Remove it

```bash
python3 scripts/start_server.py --stop
```

On the Kindle, delete the folder `koreader/plugins/trmnl.koplugin`.

Next: [use the dashboard](3-using-the-dashboard.md).
