# 6. Use it away from home

Optional. [Tailscale](https://tailscale.com) gives the Kindle a private link to your computer from any Wi-Fi. It runs only while KOReader is open. Nothing is open to the internet.

You need the `kindle` name in `~/.ssh/config` from [the books guide](4-books.md#from-apple-books-on-a-mac).

1. Install Tailscale on the dashboard computer. Note its address, which starts with `100.`:

```bash
tailscale ip -4
```

2. Download the **arm** build (not arm64) from [Tailscale's static binaries](https://pkgs.tailscale.com/stable/#static) and unpack it.

3. Copy the files to the Kindle, from `kindle-companion/dashboard`:

```bash
python3 scripts/setup_kindle.py send --ip <kindle-ip> --to /mnt/us/aviato/bin <unpacked-folder>/tailscale <unpacked-folder>/tailscaled
```

```bash
python3 scripts/setup_kindle.py send --ip <kindle-ip> --to /mnt/us/aviato ../travel-mode/travel.sh
```

```bash
ssh kindle 'echo <100-address> > /mnt/us/aviato/host'
```

4. Sign the Kindle in. This prints a link to open on your computer:

```bash
ssh kindle 'sh /mnt/us/aviato/travel.sh login'
```

5. Start and stop it with KOReader:

```bash
python3 scripts/setup_kindle.py send --ip <kindle-ip> --to /mnt/us/koreader/patches ../travel-mode/1-aviato-reader.lua ../travel-mode/9-aviato-reader.lua
```

6. Point the dashboard at the private link, then restart KOReader:

```bash
python3 scripts/setup_kindle.py install --ip <kindle-ip> --server http://127.0.0.1:18787
```

## Good to know

- After joining Wi-Fi, give Tailscale a few seconds.
- If a network has a sign-in page, finish that first or use a phone hotspot.
- **If the Kindle is lost:**
  1. Remove it from your [Tailscale devices](https://login.tailscale.com/admin/machines).
  2. Stop the server. Delete the `device_key` and `library_password` lines from `dashboard/server/config.json`, and delete the file `~/kindle-library/.opds-auth.sha256`.
  3. Start the server. It makes a new key, and the old Kindle is locked out.
- To undo it, delete the two files from `koreader/patches` and run `install` again without `--server`.
