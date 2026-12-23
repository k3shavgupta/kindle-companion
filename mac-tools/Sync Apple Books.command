#!/usr/bin/python3
"""Copy local Apple Books to private Aviato storage, then to a paired KOReader."""
import collections
import hashlib
import os
from pathlib import Path
import re
import shlex
import shutil
import subprocess as sp
import sys
import tempfile
import unicodedata
import xml.etree.ElementTree as ET
import zipfile

LIBRARY = Path.home() / 'Library/Mobile Documents/iCloud~com~apple~iBooks/Documents'
# 'aviato' is your always-on computer and 'kindle' is KOReader's SSH server.
# Give both names an entry in ~/.ssh/config (see docs/4-books.md).
ROOTS = {'aviato': 'kindle-library/Apple Books', 'kindle': '/mnt/us/documents/Apple Books'}
BLOCK = 1024 * 1024
SKIP = {'encryption.xml','rights.xml','sinf.xml','signatures.xml'}
class Skip(Exception):
    pass

def digest(f):
    h = hashlib.sha256()
    for chunk in iter(lambda: f.read(BLOCK), b''):
        h.update(chunk)
    return h.hexdigest()

def check_entry(f):
    if f.is_symlink() or f.name.endswith('.icloud') or (getattr(f.stat(), 'st_flags', 0) & 0x40000000):
        raise Skip('Not downloaded or a link')

def build(book, dest):
    check_entry(book)
    title = book.stem
    if book.suffix.lower() == '.pdf':
        if not book.is_file():
            raise Skip('Not a regular PDF')
        with book.open('rb') as f:
            if b'%PDF-' not in f.read(1024):
                raise Skip('Incomplete PDF')
            f.seek(0)
            for chunk in iter(lambda: f.read(BLOCK), b''):
                if b'/Encrypt' in chunk:
                    raise Skip('Protected PDF')
        shutil.copyfile(book, dest)
    else:
        if book.is_dir():
            entries = []
            for p in book.rglob('*'):
                check_entry(p)
                if not p.is_file():
                    continue
                rel = p.relative_to(book)
                if p.name.lower() in SKIP or p.suffix.lower() == '.sinf':
                    raise Skip('Protection or signature marker')
                if any(part.startswith('.') for part in rel.parts) or p.name in ('mimetype','iTunesArtwork') or p.suffix.lower()=='.plist':
                    continue
                entries.append((rel.as_posix(), p))
            if (book/'mimetype').read_bytes().strip() != b'application/epub+zip':
                raise Skip('Invalid EPUB type')
            with zipfile.ZipFile(dest,'w') as z:
                z.writestr(zipfile.ZipInfo('mimetype'), b'application/epub+zip')
                for name, p in sorted(entries):
                    info=zipfile.ZipInfo(name)
                    info.compress_type=zipfile.ZIP_DEFLATED
                    with p.open('rb') as src, z.open(info,'w') as out:
                        shutil.copyfileobj(src, out, BLOCK)
        else:
            shutil.copyfile(book,dest)
        with zipfile.ZipFile(dest) as z:
            if any(i.flag_bits & 1 or Path(i.filename).name.lower() in SKIP or i.filename.lower().endswith('.sinf') or '..' in Path(i.filename).parts or i.filename.startswith('/') for i in z.infolist()):
                raise Skip('Protected or unsafe EPUB')
            if z.testzip() or z.read('mimetype').strip()!=b'application/epub+zip':
                raise Skip('Damaged EPUB')
            root = ET.fromstring(z.read('META-INF/container.xml')).find('.//{*}rootfile')
            if root is None:
                raise Skip('Missing book manifest')
            opf = ET.fromstring(z.read(root.attrib['full-path']))
            title=opf.findtext('.//{*}metadata/{*}title') or title
    with dest.open('rb') as f:
        sha = digest(f)
    title = re.sub(r'[^\w .()-]+',' ',unicodedata.normalize('NFC',title))
    title = ' '.join(title.split()).strip('. ')[:58].strip() or 'Book'
    return f'{title} - {sha[:16]}{book.suffix.lower()}',sha

class Remote:
    def __init__(self, host, temp):
        self.host = host
        self.root = shlex.quote(ROOTS[host])
        self.ssh=['/usr/bin/ssh','-T','-o','StrictHostKeyChecking=yes','-o','BatchMode=yes',
                  '-o','ConnectTimeout=10','-o','ServerAliveInterval=20','-o','ControlMaster=auto',
                  '-o','ControlPersist=60','-S',str(temp/host),host]
        if host=='kindle':
            self.run('test -f /mnt/us/koreader/git-rev && test -d /mnt/us/documents && test -w /mnt/us/documents')
        self.run('umask 077; test ! -L '+self.root+' && mkdir -p '+self.root)
    def run(self,cmd,**kw):
        return sp.run(self.ssh+[cmd],check=True,stdout=sp.PIPE,timeout=1800,**kw).stdout
    def send(self,name,sha,size,source):
        path = shlex.quote(ROOTS[self.host]+'/'+name)
        check = 'sha256sum '+path+' | cut -d " " -f1'
        state = self.run('if test -L '+path+'; then echo conflict; elif test -f '+path+'; then '+check+'; else echo missing; fi').decode().strip()
        if state==sha:
            return 'matched'
        if state!='missing':
            return 'conflicts preserved'
        free=int(self.run('df -k '+self.root+' | tail -1').split()[-3])*1024
        if free-size < 256*BLOCK:
            return 'low space, skipped'
        stage=shlex.quote(ROOTS[self.host]+'/.incoming-'+os.urandom(10).hex())
        cmd=f'''set -eu; umask 077; set -C
tmp={stage}
trap 'rm -f "$tmp"' EXIT
cat > "$tmp"
test "$(sha256sum "$tmp" | cut -d " " -f1)" = "{sha}"
mv -n "$tmp" {path}
test "$({check})" = "{sha}"'''
        if isinstance(source, Remote):
            with sp.Popen(source.ssh+['cat '+shlex.quote(ROOTS[source.host]+'/'+name)],stdout=sp.PIPE) as stream:
                try:
                    self.run(cmd,stdin=stream.stdout)
                finally:
                    stream.stdout.close()
                if stream.wait()!=0:
                    raise OSError("Incomplete server transfer")
        else:
            with source.open('rb') as f:
                self.run(cmd,stdin=f)
        return 'copied'

def main():
    os.umask(0o077)
    if not LIBRARY.is_dir():
        sys.exit('Download your own EPUBs in Books on this Mac first.')
    print('Apple Books → Aviato. Only new files will be added. Use Tailscale.')
    print('Pick individual books later in KOReader. To copy everything to Kindle as well,')
    print('use home Wi-Fi and keep the paired KOReader SSH server running.')
    answer='library' if sys.argv[1:]==['--library-only'] else input(
        'Return = library only, PDF = include PDFs, ALL = send all EPUBs to Kindle, BOTH = send all EPUBs and PDFs, Q = cancel: ').strip().lower()
    if answer not in ('','library','pdf','all','both'):return
    suffix={'.epub','.pdf'} if answer in ('both','pdf') else {'.epub'}
    books=sorted(f for f in LIBRARY.iterdir() if f.suffix.lower() in suffix and not f.name.startswith('.'))
    if not books:sys.exit('No downloaded books found.')
    counts=collections.Counter()
    with tempfile.TemporaryDirectory(prefix='book-',dir='/tmp') as folder:
        tmp=Path(folder)
        a=Remote('aviato',tmp)
        try:k=Remote('kindle',tmp) if answer in ('all','both') else None
        except (sp.SubprocessError,OSError):
            print('Kindle offline. Saving to Aviato only. Run again later to deliver to Kindle.')
            k=None
        for i,b in enumerate(books,1):
            print(f'{i}/{len(books)}',flush=True)
            out=tmp/'book'
            try:
                name,h=build(b,out)
                n=out.stat().st_size
                result=a.send(name,h,n,out)
                counts['Aviato '+result]+=1
                if k and result in ('copied','matched'):
                    try:counts['Kindle '+k.send(name,h,n,a)]+=1
                    except (sp.SubprocessError,OSError):
                        print('Kindle interrupted. Continuing to Aviato. Run again to retry.')
                        k=None
            except Skip as e:counts[str(e)]+=1
            except (KeyError,ET.ParseError,zipfile.BadZipFile):counts['Invalid book, skipped']+=1
            finally:out.unlink(missing_ok=True)
        if k:k.run('sync')
        for host in ['aviato','kindle']:
            if (tmp/host).exists():sp.run(['/usr/bin/ssh','-S',str(tmp/host),'-O','exit',host],stderr=sp.DEVNULL)
    print('\n'.join(f'{key}: {value}' for key,value in counts.items()))
    print('Open KOReader → OPDS catalog → Aviato to choose books. Repeat this shortcut to add new books.')

if __name__=='__main__':
    try:main()
    except (OSError,sp.SubprocessError) as e:
        sys.exit('Transfer stopped safely. Check Tailscale, free space, and Kindle Wi-Fi. Re-run to resume. '+type(e).__name__)
