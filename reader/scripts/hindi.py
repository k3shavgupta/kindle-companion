"""Translate English to Hindi locally using the installed Argos model.

Input on stdin: either plain English text, or JSON {"text": ..., "context": ...}
where context is the selected book passage. Context is never translated; it is
only read for gender clues (see fix_gender below).
"""
from pathlib import Path
import json
import re
import sys


# ---------------------------------------------------------------- gender --
# The Argos en-hi model translates each sentence alone. English verbs carry no
# gender, so "Meera couldn't send it" comes back with masculine "सकता". When
# the English shows the subject is female, rewrite that subject's own verb
# forms in its own clause. Anything unclear is left exactly as translated.

FEMALE_PRONOUNS = {"she", "her", "hers", "herself"}
MALE_PRONOUNS = {"he", "him", "his", "himself"}
# Words that mark a female subject on their own ("Mrs. Rao", "The girl").
FEMALE_NOUNS = {
    "mrs", "ms", "miss", "madam", "lady", "queen", "princess", "duchess",
    "mother", "mom", "mum", "sister", "aunt", "grandmother", "grandma",
    "girl", "woman", "daughter", "wife", "niece", "nun", "actress", "widow",
}
# Capitalised words that start sentences but are not names.
NOT_NAMES = {
    "the", "a", "an", "this", "that", "these", "those", "it", "its", "they",
    "we", "i", "you", "he", "she", "there", "here", "when", "if", "because",
    "after", "before", "in", "on", "at", "as", "but", "and", "so", "then",
    "now", "later", "today", "yesterday", "tomorrow", "his", "her", "my",
    "our", "your", "their", "one", "some", "many", "everyone", "nobody",
    "someone", "what", "why", "how", "where", "who", "which", "while",
    "although", "though", "during", "since", "until", "once", "also",
    "still", "even", "mr", "sir", "king", "prince", "lord", "father",
    "brother", "uncle", "boy", "man", "son", "husband",
    "monday", "tuesday", "wednesday", "thursday", "friday", "saturday",
    "sunday", "january", "february", "march", "april", "may", "june", "july",
    "august", "september", "october", "november", "december",
}
# Masculine singular forms that agree with the subject, and their feminine.
FEMININE = {
    "सकता": "सकती", "रहा": "रही", "चुका": "चुकी", "पाया": "पाई",
    "गया": "गई", "हुआ": "हुई", "था": "थी",
    "करता": "करती", "जाता": "जाती", "चाहता": "चाहती", "लगता": "लगती",
    "पाता": "पाती", "होता": "होती", "आता": "आती", "देता": "देती",
    "लेता": "लेती", "रहता": "रहती", "सोचता": "सोचती", "जानता": "जानती",
    "मानता": "मानती", "बोलता": "बोलती", "कहता": "कहती", "पढ़ता": "पढ़ती",
    "लिखता": "लिखती", "समझता": "समझती", "देखता": "देखती", "सुनता": "सुनती",
    "बैठता": "बैठती", "चलता": "चलती", "डरता": "डरती",
}
# The subject clause ends at a conjunction or punctuation.
CLAUSE_END = re.compile(r"\s(?:क्योंकि|और|लेकिन|परंतु|किंतु|मगर|जब|तो|कि|ताकि|जबकि|अगर|यदि)\s|[,;:]")
# A postposition straight after the subject means it does not govern the verb
# ("मीरा ने", "मीरा को", "मीरा का भाई").
OBLIQUE = {"ने", "को", "का", "की", "के", "से", "में", "पर"}
HONORIFICS = {"श्रीमती", "सुश्री", "कुमारी", "रानी", "डॉ.", "डॉ"}


def _words(text):
    return re.findall(r"[A-Za-z']+", text)


def _sentences(text):
    return [s for s in re.split(r"(?<=[.!?])\s+|\n+", text) if s.strip()]


def _female_name(name, evidence):
    """True if the evidence calls this name "she" and never uses he/him/his."""
    lowered = {w.lower() for w in _words(evidence)}
    if lowered & MALE_PRONOUNS:
        return False
    sentences = _sentences(evidence)
    for i, sentence in enumerate(sentences):
        if name in _words(sentence):
            # The name and a female pronoun in the same or the next sentence.
            nearby = " ".join(sentences[i:i + 2])
            if {w.lower() for w in _words(nearby)} & FEMALE_PRONOUNS:
                return True
    return False


def female_subject(english, evidence):
    """Is the grammatical subject at the start of this English sentence female?"""
    words = _words(english)
    if not words:
        return False
    first = words[0].lower()
    if first == "she" or first in FEMALE_NOUNS:
        return True
    if first in ("the", "a", "an", "my", "his", "her", "their", "our", "your") and len(words) > 1:
        return words[1].lower() in FEMALE_NOUNS
    if words[0][0].isupper() and first not in NOT_NAMES:
        return _female_name(words[0], evidence)
    return False


def fix_gender(english, hindi, evidence):
    """Feminine verb agreement for a female subject; otherwise unchanged."""
    if not female_subject(english, evidence):
        return hindi
    end = CLAUSE_END.search(hindi)
    clause, rest = (hindi[:end.start()], hindi[end.start():]) if end else (hindi, "")
    tokens = clause.split()
    if not tokens:
        return hindi
    # Skip an honorific so the subject word is the name itself.
    at = 1 if tokens[0] in HONORIFICS and len(tokens) > 2 else 0
    if len(tokens) > at + 1 and tokens[at + 1] in OBLIQUE:
        return hindi
    if "ने" in tokens:  # Perfective with ने agrees with the object, not the subject.
        return hindi
    fixed = [FEMININE.get(t.rstrip("।"), t.rstrip("।")) + ("।" if t.endswith("।") else "") for t in tokens]
    return " ".join(fixed) + rest


# ------------------------------------------------------------ translation --
def read_input(raw):
    """Plain text or {"text", "context"} JSON from the Node side."""
    text = raw.decode("utf-8")
    if text.startswith("{"):
        data = json.loads(text)
        return str(data.get("text", "")), str(data.get("context", ""))
    return text, ""


def main():
    import ctranslate2
    import sentencepiece

    root = Path("/opt/hindi/en_hi")
    tokenizer = sentencepiece.SentencePieceProcessor(model_file=str(root / "sentencepiece.model"))
    translator = ctranslate2.Translator(str(root / "model"), compute_type="int8", intra_threads=2)
    raw = sys.stdin.buffer.read(65537)
    if len(raw) > 65536:
        raise ValueError("The passage is too long.")
    text, context = read_input(raw)
    if len(text.encode("utf-8")) > 32768:
        raise ValueError("The passage is too long.")
    sentences = [s.strip() for s in re.split(r"\n+|(?<=[.!?])\s+(?=[A-Z])", text) if s.strip()]
    pieces = [tokenizer.encode(s, out_type=str) for s in sentences]
    if not pieces or any(len(t) > 480 for t in pieces):
        raise ValueError("Select a shorter passage.")
    results = translator.translate_batch(pieces, beam_size=4, max_batch_size=8, max_decoding_length=512)
    # Gender clues come from the English answer and the passage it explains.
    evidence = text + "\n" + context
    output = " ".join(
        fix_gender(english, tokenizer.decode(result.hypotheses[0]), evidence)
        for english, result in zip(sentences, results)
    )
    sys.stdout.buffer.write(output.encode("utf-8"))


if __name__ == "__main__":
    main()
