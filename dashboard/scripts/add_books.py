"""Add your own DRM-free books to the library the Books tab shows.

  python3 scripts/add_books.py ~/Downloads/*.epub ~/Documents/paper.pdf

Books are copied to ~/kindle-library/Apple Books. The originals are not touched.
On a Mac, "mac-tools/Sync Apple Books.command" does the same for Apple Books."""
import hashlib, re, shutil, sys, unicodedata, zipfile
from pathlib import Path
from xml.etree import ElementTree as ET

BOOKS = Path.home() / "kindle-library" / "Apple Books"
DRM = {"encryption.xml", "rights.xml", "sinf.xml"}  # files that mark a protected EPUB


def epub_title(path):
    with zipfile.ZipFile(path) as z:
        if any(Path(n).name.lower() in DRM for n in z.namelist()):
            raise ValueError("protected book (DRM)")
        root = ET.fromstring(z.read("META-INF/container.xml")).find(".//{*}rootfile")
        return ET.fromstring(z.read(root.attrib["full-path"])).findtext(".//{*}metadata/{*}title")


def add(path):
    kind = path.suffix.lower()
    if kind not in (".epub", ".pdf") or not path.is_file():
        raise ValueError("not an EPUB or PDF file")
    title = (epub_title(path) if kind == ".epub" else None) or path.stem
    title = re.sub(r"[^\w .()-]+", " ", unicodedata.normalize("NFC", title))
    title = " ".join(title.split()).strip(". ")[:58].strip() or "Book"
    # The Kindle checks this hash after each download, so the name must match the file
    digest = hashlib.sha256(path.read_bytes()).hexdigest()[:16]
    target = BOOKS / f"{title} - {digest}{kind}"
    if any(BOOKS.glob(f"*{digest}{kind}")):
        return f"already there: {title}"
    shutil.copyfile(path, target)
    return f"added: {title}"


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    BOOKS.mkdir(parents=True, exist_ok=True)
    for name in sys.argv[1:]:
        try:
            print(add(Path(name).expanduser()))
        except (ValueError, KeyError, AttributeError, OSError, ET.ParseError, zipfile.BadZipFile) as e:
            print(f"skipped {name}: {e}")


if __name__ == "__main__":
    main()
