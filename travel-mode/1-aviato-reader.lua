-- Use KOReader's lifetime, without changing the Kindle firmware or system routes.
os.execute("setsid sh /mnt/us/aviato/travel.sh start </dev/null >/dev/null 2>&1 &")
