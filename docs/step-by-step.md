# Step by step, with pictures

From a normal Kindle to a working dashboard. Do the steps in order. Each one links to a guide with more detail.

![A Kindle on its side showing the habits screen, and a Kindle upright showing a sleep screen](img/hero.png)

*The Kindles are drawn. The screens are what the software really shows, with example data.*

**You need:** a Kindle, and a Mac or Linux computer that stays on. Both on the same Wi-Fi.

## Step 1. Check your Kindle

1. Turn on **Airplane Mode** and leave it on. This stops an update that could block the jailbreak.
2. Open Settings > Device options > **Device info**.
3. Write down the firmware version and the first 8 characters of the serial number.

## Step 2. Download this project

On your computer, open Terminal and run:

```bash
git clone https://github.com/k3shavgupta/kindle-companion.git
```

```bash
cd kindle-companion/dashboard
```

Run every other command on this page from this folder.

## Step 3. Jailbreak and install KOReader

1. Find the method for your Kindle:

```bash
python3 scripts/pick_jailbreak.py --serial <first-8-characters> --firmware <version>
```

2. Follow the guide it links to on kindlemodding.org.
3. Install KOReader. On firmware 5.16.3 and later, type `;kpm update` in the Kindle's search bar, then `;kpm install koreader`.
4. Open KOReader from your Library.

This is at your own risk. More: [guide 1](1-jailbreak-and-koreader.md).

## Step 4. Start the dashboard on your computer

```bash
python3 scripts/start_server.py
```

You should see something like this:

```
"running": true,
"server_url": "http://192.168.1.10:8787",
"studio": "http://192.168.1.10:8787/studio?k=...",
```

Keep the `studio` link. It opens your settings page, so do not share it.

## Step 5. Let your computer reach the Kindle

On the Kindle, in KOReader:

1. Tap the top of the screen, then the gear, then **Network**. Turn on Wi-Fi.
2. Open **SSH server** and tick **Login without password**.
3. Tap **SSH server** at the top of that menu to start it.
4. A message shows the Kindle's IP address, such as `192.168.1.50`. Write it down.

## Step 6. Put the dashboard on the Kindle

```bash
python3 scripts/setup_kindle.py install --ip <kindle-ip>
```

Look for `"ok": true` and `"kindle_can_reach_server": true`.

Then on the Kindle: tap the top of the screen > ☰ > **Exit** > **Restart KOReader**. The dashboard opens by itself:

![The Today screen, with weather, tasks and seven buttons on the left](img/today.png)

If it does not open, tap the top of the screen, then the tools icon > **TRMNL Display** > **Start dashboard**:

![The TRMNL Display menu in KOReader, with Start dashboard as the third item](img/menu-start-dashboard.png)

## Step 7. Lock the connection

Step 5 left the Kindle open to anyone on your Wi-Fi. Close it now, in the same **SSH server** menu:

1. Tap **SSH server** to stop it. The options below it are greyed out while it runs.
2. Tick **Login with key only**. This also turns off login without a password.
3. Tick **Start SSH server with KOReader**.
4. Tap **SSH server** to start it again.

Only your computer can connect now.

## Step 8. Choose your screens

Open the studio link from step 4. Tick up to 8 screens and use the arrows to order them.

![Kindle Studio, with a preview of each screen, tick boxes and arrows](img/studio-screens.png)

In **Settings**, add your city, calendars and habits. Then press **Save to Kindle**.

![Kindle Studio settings, with fields for city, calendars and habits](img/studio-settings.png)

Tap an empty part of the Kindle's screen to see the changes.

## Step 9. Open it from a book

Set this up once. With a book open in KOReader:

1. Tap the top of the screen > gear > **Taps and gestures** > **Gestures in reader** > **Long-press on corner** > **Bottom left**.
2. Under **General**, tick **TRMNL: Start dashboard**.

![Hold the bottom-left corner for the dashboard and the bottom-right corner for Ask AI](img/corners.png)

The right corner works the same way once you add the AI Reader in step 11.

**The dashboard is done.** Everything below is optional.

## Step 10. Add your books

EPUB or PDF, without DRM:

```bash
python3 scripts/add_books.py ~/Downloads/*.epub
```

Tick **Books** in the studio. On the Kindle, tap **Books**, then tap a title to download and open it.

![The Books screen, with a list of titles and Read buttons](img/books.png)

More: [guide 4](4-books.md).

## Step 11. Add the AI Reader

It explains pages, answers questions about your book without spoilers, makes flashcards and builds a morning newspaper.

1. Start it and choose an AI: [guide 5](5-ai-reader.md). It can run on your own computer for free.
2. Open `http://<computer-ip>:8080/pair` in your browser and enter the PIN from guide 5. After that, you can make more PINs on the **Devices** page:

![The Devices page, with a Create pairing PIN button](img/reader-pin.png)

3. Connect it and send the plugin to the Kindle. Each PIN works once, so use a new one here:

```bash
python3 scripts/connect_reader.py <new-pin>
```

```bash
python3 scripts/setup_kindle.py send --ip <kindle-ip> ../reader/koreader/aviato.koplugin
```

4. Restart KOReader. Tap **AI Reader** on the dashboard:

![The AI Reader screen, with Ask AI, Book memory, the Daily and revision](img/reader.png)

When you come back to a book later, it reminds you where you were:

![Welcome back, with a short passage from the last page and buttons for a recap](img/welcome-back.png)

## Step 12. Add sleep screens

```bash
python3 scripts/setup_kindle.py send --ip <kindle-ip> --to /mnt/us/screensavers ../sleep-screens/space/*.png
```

```bash
python3 scripts/setup_kindle.py send --ip <kindle-ip> --to /mnt/us/koreader/patches ../sleep-screens/2-sleep-screen-once.lua
```

Restart KOReader. The Kindle now shows one of these when it sleeps:

| | | | | |
| --- | --- | --- | --- | --- |
| ![Cloud voyager](../sleep-screens/space/01-cloud-voyager.png) | ![Ringed giant](../sleep-screens/space/02-ringed-giant.png) | ![Lighthouse moon](../sleep-screens/space/03-lighthouse-moon.png) | ![Mothership](../sleep-screens/space/04-mothership.png) | ![Liftoff](../sleep-screens/space/05-liftoff.png) |

## Next

- [Use it every day](3-using-the-dashboard.md)
- [Use it away from home](6-away-from-home.md)
- [Web browser and dictionary](7-extras.md)
- [Fix problems](8-troubleshooting.md)

Made it work on another Kindle? [Tell us which one](https://github.com/k3shavgupta/kindle-companion/issues), with a photo if you can.
