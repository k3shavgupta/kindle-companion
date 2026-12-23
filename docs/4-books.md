# 4. Add your books

Books live on your computer in `~/kindle-library/Apple Books`. The Kindle downloads one when you tap it, so it stays light. The folder keeps that name even if you do not use Apple Books.

## Add books

EPUB and PDF, without DRM. From `kindle-companion/dashboard`:

```bash
python3 scripts/add_books.py ~/Downloads/*.epub
```

It copies the files and leaves the originals alone. In the studio, make sure **Books** is one of your screens, then tap **Books** on the Kindle.

"No library sign-in on this Kindle" means the plugin is older than the library. Run `setup_kindle.py install --ip <kindle-ip>` again and restart KOReader.

## From Apple Books on a Mac

`mac-tools/Sync Apple Books.command` copies your downloaded, DRM-free Apple Books to the computer that runs the dashboard. It needs two names in `~/.ssh/config` on the Mac:

```
Host aviato
  HostName <address-of-the-dashboard-computer>
  User <your-user-name-there>

Host kindle
  HostName <kindle-ip>
  Port 2222
  User root
```

Connect to each once in Terminal (`ssh aviato`, `ssh kindle`) to accept its key. Then double-click the file. Return copies EPUBs to the computer only.

If the dashboard runs on this same Mac, use `add_books.py` instead.
