"""Install only the data files needed for offline Hindi in the reader image."""
import hashlib
from pathlib import Path
from tempfile import TemporaryFile
from urllib.request import Request, urlopen
from zipfile import ZipFile

url = "https://argos-net.com/v1/translate-en_hi-1_1.argosmodel"
expected = "60470a003a9c7339db8c060ed8eafc7cf999ba90dfa5dceebd8d0a4f75f1d3f0"
# argos-net.com answers 403 to urllib's default "Python-urllib/x.y" agent but
# serves any named client, so identify the build. The sha256 check below is
# what actually guarantees we got the right model, not the server.
request = Request(url, headers={"User-Agent": "aviato-reader-build/1.0"})
with TemporaryFile() as tmp, urlopen(request, timeout=120) as source:
    digest = hashlib.sha256()
    while block := source.read(1024 * 1024):
        digest.update(block)
        tmp.write(block)
    if digest.hexdigest() != expected:
        raise RuntimeError("Unexpected English to Hindi model archive.")
    with ZipFile(tmp) as archive:
        for name in ["metadata.json", "README.md", "sentencepiece.model", "model/model.bin", "model/shared_vocabulary.txt"]:
            archive.extract("en_hi/" + name, Path("/opt/hindi"))
