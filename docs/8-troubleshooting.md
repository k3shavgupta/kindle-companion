# 8. Fix problems

| Problem | Try |
| --- | --- |
| Dashboard does not show | Tools > TRMNL Display > **Start dashboard** |
| Holding a corner does nothing | [Set up the corner](3-using-the-dashboard.md#open-it-from-a-corner) once |
| "Failed to reach the server" | Check Wi-Fi, then restart KOReader. Check that the computer is awake |
| Away-from-home link stays down after restarting KOReader | An early `travel.sh` could miss a quick restart. [Send the current one](6-away-from-home.md) (step 3) and restart KOReader |
| `kindle_can_reach_server` is false | Allow port 8787 in the computer's firewall. Do not use a guest network |
| `first login` failed | Tick **Login without password**, start the SSH server and check the IP |
| Cannot find the Kindle's IP | `python3 scripts/setup_kindle.py find`, or KOReader > Network > Network info |
| The computer's address changed | Run `setup_kindle.py install --ip <kindle-ip>` again. Reserve the address in your router |
| The Kindle never sleeps | The dashboard keeps it awake. Add the [idle sleep patch](7-extras.md#sleep-when-idle) |
| The screen stops answering taps after 10 idle minutes | The first version of the idle sleep patch could freeze KOReader. [Send the current one](7-extras.md#sleep-when-idle) and restart KOReader |
| Half the screen is old | Tools > TRMNL Display > E-ink refresh type > **Full** |
| Picture is upside down | Studio > Settings > Screen direction |
| "Aviato Reader is unavailable" | Start the reader, then run `connect_reader.py` again with a new PIN |
| AI answers say "Demo" | No AI is set up. See [Choose an AI](5-ai-reader.md#choose-an-ai) |
| AI is slow | A small computer takes 10 to 40 seconds with Ollama. Use a smaller model or an outside AI |
| No newspaper | It is built overnight. To build one now: `npm run cli -- newspaper` |

**Logs**

- Dashboard: `dashboard/server/server.log` on macOS, or `journalctl --user -u kindle-trmnl` on Linux.
- Reader: `docker compose logs aviato-reader`
- Kindle: `koreader/crash.log`

Still stuck? [Open an issue](https://github.com/k3shavgupta/kindle-companion/issues). Remove keys, addresses and your studio link from anything you paste.
