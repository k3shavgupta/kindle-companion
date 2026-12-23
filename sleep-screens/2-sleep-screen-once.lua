-- One-time setup: on sleep, show a random wallpaper from /mnt/us/screensavers.
-- Runs at the next KOReader start, then deletes itself so later menu changes stick.
local dir = "/mnt/us/screensavers"
local lfs = require("libs/libkoreader-lfs")
if lfs.attributes(dir, "mode") == "directory" then
    G_reader_settings:saveSetting("screensaver_type", "random_image")
    G_reader_settings:saveSetting("screensaver_dir", dir)
    G_reader_settings:saveSetting("screensaver_show_message", false) -- no "Sleeping" box over the art
    G_reader_settings:flush()
end
os.remove("/mnt/us/koreader/patches/2-sleep-screen-once.lua")
