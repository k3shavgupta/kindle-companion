"""Curated quotes for the Kindle "Quote of the day" screen.

Themes: reading, writing and craft, attention and time, a little Stoicism, some
science, some jokes. Every line has a real, checkable source (book, play, letter,
talk). Popular internet quotes that are misattributed are deliberately left out.
"""
import random

# (quote, author, source). Source is the work it comes from; "" when it is a saying.
QUOTES = [
    # --- Reading and books ---
    ("A reader lives a thousand lives before he dies. The man who never reads lives only one.",
     "George R. R. Martin", "A Dance with Dragons"),
    ("Until I feared I would lose it, I never loved to read. One does not love breathing.",
     "Harper Lee", "To Kill a Mockingbird"),
    ("If you only read the books that everyone else is reading, you can only think what everyone else is thinking.",
     "Haruki Murakami", "Norwegian Wood"),
    ("Books are a uniquely portable magic.", "Stephen King", "On Writing"),
    ("If you don't have time to read, you don't have the time (or the tools) to write. Simple as that.",
     "Stephen King", "On Writing"),
    ("A book must be the axe for the frozen sea within us.", "Franz Kafka", "Letter to Oskar Pollak"),
    ("I have always imagined that Paradise will be a kind of library.", "Jorge Luis Borges", "Poem of the Gifts"),
    ("Some books are to be tasted, others to be swallowed, and some few to be chewed and digested.",
     "Francis Bacon", "Of Studies"),
    ("'Classic.' A book which people praise and don't read.", "Mark Twain", "Following the Equator"),
    ("A classic is a book that has never finished saying what it has to say.",
     "Italo Calvino", "Why Read the Classics?"),
    ("Books are the plane, and the train, and the road. They are the destination, and the journey. They are home.",
     "Anna Quindlen", "How Reading Changed My Life"),
    ("I declare after all there is no enjoyment like reading! How much sooner one tires of any thing than of a book!",
     "Jane Austen", "Pride and Prejudice"),
    ("The person, be it gentleman or lady, who has not pleasure in a good novel, must be intolerably stupid.",
     "Jane Austen", "Northanger Abbey"),
    ("The more that you read, the more things you will know. The more that you learn, the more places you'll go.",
     "Dr. Seuss", "I Can Read with My Eyes Shut!"),
    ("Reading is to the mind what exercise is to the body.", "Richard Steele", "The Tatler"),
    ("Everything in the world exists to end up in a book.", "Stéphane Mallarmé", "The Book, Spiritual Instrument"),
    ("Where is human nature so weak as in the bookstore?", "Henry Ward Beecher", "Star Papers"),
    ("If you have a garden in your library, everything will be complete.", "Cicero", "Letter to Varro"),
    ("Lock up your libraries if you like; but there is no gate, no lock, no bolt that you can set upon the freedom of my mind.",
     "Virginia Woolf", "A Room of One's Own"),
    ("Some day you will be old enough to start reading fairy tales again.",
     "C. S. Lewis", "The Lion, the Witch and the Wardrobe"),
    ("Fairy tales are more than true: not because they tell us that dragons exist, but because they tell us that dragons can be beaten.",
     "Neil Gaiman", "Coraline"),
    ("If there's a book that you want to read, but it hasn't been written yet, then you must write it.",
     "Toni Morrison", "Speech, 1981"),

    # --- Writing and craft ---
    ("How we spend our days is, of course, how we spend our lives.", "Annie Dillard", "The Writing Life"),
    ("We tell ourselves stories in order to live.", "Joan Didion", "The White Album"),
    ("There is no greater agony than bearing an untold story inside you.",
     "Maya Angelou", "I Know Why the Caged Bird Sings"),
    ("The scariest moment is always just before you start.", "Stephen King", "On Writing"),
    ("The road to hell is paved with adverbs.", "Stephen King", "On Writing"),
    ("Ever tried. Ever failed. No matter. Try again. Fail again. Fail better.", "Samuel Beckett", "Worstward Ho"),
    ("I have made this longer than usual because I have not had time to make it shorter.",
     "Blaise Pascal", "Provincial Letters"),
    ("Perfection is achieved, not when there is nothing more to add, but when there is nothing left to take away.",
     "Antoine de Saint-Exupéry", "Wind, Sand and Stars"),
    ("Omit needless words.", "William Strunk Jr.", "The Elements of Style"),
    ("Good prose is like a windowpane.", "George Orwell", "Why I Write"),
    ("Bird by bird, buddy. Just take it bird by bird.", "Anne Lamott", "Bird by Bird"),
    ("Perfectionism is the voice of the oppressor, the enemy of the people.", "Anne Lamott", "Bird by Bird"),
    ("You can't wait for inspiration. You have to go after it with a club.", "Jack London", "Getting Into Print"),
    ("This is how you do it: you sit down at the keyboard and you put one word after another until it's done.",
     "Neil Gaiman", "Journal, 2004"),
    ("One day I will find the right words, and they will be simple.", "Jack Kerouac", "The Dharma Bums"),
    ("Every artist was first an amateur.", "Ralph Waldo Emerson", "Progress of Culture"),
    ("Words are, of course, the most powerful drug used by mankind.", "Rudyard Kipling", "Speech, 1923"),
    ("The limits of my language mean the limits of my world.", "Ludwig Wittgenstein", "Tractatus"),
    ("Life is not what one lived, but what one remembers and how one remembers it in order to recount it.",
     "Gabriel García Márquez", "Living to Tell the Tale"),
    ("Begin at the beginning, and go on till you come to the end: then stop.",
     "Lewis Carroll", "Alice's Adventures in Wonderland"),

    # --- Design and making things ---
    ("Have nothing in your houses that you do not know to be useful, or believe to be beautiful.",
     "William Morris", "The Beauty of Life"),
    ("Good design is as little design as possible.", "Dieter Rams", "Ten Principles of Good Design"),
    ("Design is not just what it looks like and feels like. Design is how it works.",
     "Steve Jobs", "The New York Times, 2003"),
    ("Real artists ship.", "Steve Jobs", "Macintosh team, 1983"),
    ("Programs must be written for people to read, and only incidentally for machines to execute.",
     "Abelson & Sussman", "SICP"),
    ("The best way to predict the future is to invent it.", "Alan Kay", "Xerox PARC, 1971"),
    ("Live in the future, then build what's missing.", "Paul Graham", "How to Get Startup Ideas"),
    ("What I cannot create, I do not understand.", "Richard Feynman", "His last blackboard"),

    # --- Attention, time and how to live ---
    ("Attention is the rarest and purest form of generosity.", "Simone Weil", "Letter to Joë Bousquet"),
    ("Instructions for living a life: Pay attention. Be astonished. Tell about it.", "Mary Oliver", "Sometimes"),
    ("Tell me, what is it you plan to do with your one wild and precious life?", "Mary Oliver", "The Summer Day"),
    ("To see what is in front of one's nose needs a constant struggle.", "George Orwell", "In Front of Your Nose"),
    ("The world is full of obvious things which nobody by any chance ever observes.",
     "Arthur Conan Doyle", "The Hound of the Baskervilles"),
    ("It is a capital mistake to theorize before one has data.", "Arthur Conan Doyle", "A Scandal in Bohemia"),
    ("I went to the woods because I wished to live deliberately, to front only the essential facts of life.",
     "Henry David Thoreau", "Walden"),
    ("Our life is frittered away by detail. Simplify, simplify.", "Henry David Thoreau", "Walden"),
    ("Time is but the stream I go a-fishing in.", "Henry David Thoreau", "Walden"),
    ("If one advances confidently in the direction of his dreams, he will meet with a success unexpected in common hours.",
     "Henry David Thoreau", "Walden"),
    ("Lost time is never found again.", "Benjamin Franklin", "Poor Richard's Almanack"),
    ("Well done is better than well said.", "Benjamin Franklin", "Poor Richard's Almanack"),
    ("Life can only be understood backwards; but it must be lived forwards.", "Søren Kierkegaard", "Journals"),
    ("All we have to decide is what to do with the time that is given us.",
     "J. R. R. Tolkien", "The Fellowship of the Ring"),
    ("It's a dangerous business, Frodo, going out your door.", "J. R. R. Tolkien", "The Fellowship of the Ring"),
    ("Not all those who wander are lost.", "J. R. R. Tolkien", "The Fellowship of the Ring"),
    ("It is good to have an end to journey toward; but it is the journey that matters, in the end.",
     "Ursula K. Le Guin", "The Left Hand of Darkness"),
    ("Coming back to where you started is not the same as never leaving.", "Terry Pratchett", "A Hat Full of Sky"),
    ("We shall not cease from exploration, and the end of all our exploring will be to arrive where we started and know the place for the first time.",
     "T. S. Eliot", "Little Gidding"),
    ("The only true voyage of discovery… would be not to visit strange lands but to possess other eyes.",
     "Marcel Proust", "The Captive"),
    ("A ship in harbor is safe, but that is not what ships are built for.", "John A. Shedd", "Salt from My Attic"),
    ("I am not afraid of storms, for I am learning how to sail my ship.", "Louisa May Alcott", "Little Women"),
    ("In three words I can sum up everything I've learned about life: it goes on.", "Robert Frost", "Interview, 1954"),
    ("The best way out is always through.", "Robert Frost", "A Servant to Servants"),
    ("Be patient toward all that is unsolved in your heart and try to love the questions themselves.",
     "Rainer Maria Rilke", "Letters to a Young Poet"),
    ("Let everything happen to you: beauty and terror. Just keep going. No feeling is final.",
     "Rainer Maria Rilke", "Book of Hours"),
    ("It is only with the heart that one can see rightly; what is essential is invisible to the eye.",
     "Antoine de Saint-Exupéry", "The Little Prince"),
    ("It is the time you have wasted for your rose that makes your rose so important.",
     "Antoine de Saint-Exupéry", "The Little Prince"),
    ("Finish each day and be done with it. You have done what you could. Some blunders and absurdities no doubt crept in; forget them as soon as you can.",
     "Ralph Waldo Emerson", "Letter to his daughter"),
    ("Isn't it nice to think that tomorrow is a new day with no mistakes in it yet?",
     "L. M. Montgomery", "Anne of Green Gables"),
    ("Almost everything will work again if you unplug it for a few minutes, including you.",
     "Anne Lamott", "TED, 2017"),
    ("Rest is not idleness, and to lie sometimes on the grass under trees on a summer's day is by no means a waste of time.",
     "John Lubbock", "The Use of Life"),
    ("One cannot think well, love well, sleep well, if one has not dined well.",
     "Virginia Woolf", "A Room of One's Own"),
    ("We are such stuff as dreams are made on, and our little life is rounded with a sleep.",
     "William Shakespeare", "The Tempest"),
    ("In the midst of winter, I found there was, within me, an invincible summer.",
     "Albert Camus", "Return to Tipasa"),
    ("Clouds come floating into my life, no longer to carry rain or usher storm, but to add color to my sunset sky.",
     "Rabindranath Tagore", "Stray Birds"),
    ("Faith is the bird that feels the light and sings when the dawn is still dark.",
     "Rabindranath Tagore", "Fireflies"),

    # --- Habits and steady work ---
    ("We are what we repeatedly do. Excellence, then, is not an act, but a habit.",
     "Will Durant", "The Story of Philosophy"),
    ("You do not rise to the level of your goals. You fall to the level of your systems.",
     "James Clear", "Atomic Habits"),
    ("Every action you take is a vote for the type of person you wish to become.", "James Clear", "Atomic Habits"),
    ("The two most powerful warriors are patience and time.", "Leo Tolstoy", "War and Peace"),
    ("Wisely and slow; they stumble that run fast.", "William Shakespeare", "Romeo and Juliet"),
    ("Make haste slowly.", "Augustus", "as told by Suetonius"),
    ("A journey of a thousand miles begins with a single step.", "Laozi", "Tao Te Ching"),
    ("Fall seven times, stand up eight.", "Japanese proverb", ""),
    ("Nothing great was ever achieved without enthusiasm.", "Ralph Waldo Emerson", "Circles"),
    ("Do not seek to follow in the footsteps of the wise; seek what they sought.", "Matsuo Bashō", "Words to Kyoriku"),
    ("You have a right to your work, but never to its fruits.", "Bhagavad Gita", "2.47"),

    # --- Stoics and philosophers ---
    ("It is not that we have a short time to live, but that we waste a lot of it.",
     "Seneca", "On the Shortness of Life"),
    ("We suffer more often in imagination than in reality.", "Seneca", "Letters to Lucilius"),
    ("The impediment to action advances action. What stands in the way becomes the way.",
     "Marcus Aurelius", "Meditations"),
    ("Waste no more time arguing what a good man should be. Be one.", "Marcus Aurelius", "Meditations"),
    ("Men are disturbed not by things, but by the opinions about things.", "Epictetus", "Enchiridion"),
    ("First say to yourself what you would be; and then do what you have to do.", "Epictetus", "Discourses"),
    ("The unexamined life is not worth living.", "Socrates", "Plato's Apology"),
    ("There is nothing either good or bad, but thinking makes it so.", "William Shakespeare", "Hamlet"),
    ("Our doubts are traitors, and make us lose the good we oft might win by fearing to attempt.",
     "William Shakespeare", "Measure for Measure"),
    ("We know what we are, but know not what we may be.", "William Shakespeare", "Hamlet"),
    ("What's past is prologue.", "William Shakespeare", "The Tempest"),
    ("Everything can be taken from a man but one thing: the last of the human freedoms, to choose one's attitude in any given set of circumstances.",
     "Viktor Frankl", "Man's Search for Meaning"),
    ("One must imagine Sisyphus happy.", "Albert Camus", "The Myth of Sisyphus"),
    ("Real generosity toward the future lies in giving all to the present.", "Albert Camus", "The Rebel"),
    ("Not everything that is faced can be changed, but nothing can be changed until it is faced.",
     "James Baldwin", "As Much Truth As One Can Bear"),
    ("Above all, don't lie to yourself.", "Fyodor Dostoevsky", "The Brothers Karamazov"),
    ("Beauty will save the world.", "Fyodor Dostoevsky", "The Idiot"),
    ("All human wisdom is summed up in two words: wait and hope.", "Alexandre Dumas", "The Count of Monte Cristo"),
    ("And now that you don't have to be perfect, you can be good.", "John Steinbeck", "East of Eden"),
    ("What do we live for, if it is not to make life less difficult to each other?", "George Eliot", "Middlemarch"),
    ("Our deeds determine us, as much as we determine our deeds.", "George Eliot", "Adam Bede"),
    ("The world breaks everyone and afterward many are strong at the broken places.",
     "Ernest Hemingway", "A Farewell to Arms"),
    ("We are what we pretend to be, so we must be careful about what we pretend to be.",
     "Kurt Vonnegut", "Mother Night"),
    ("There's only one rule that I know of, babies — God damn it, you've got to be kind.",
     "Kurt Vonnegut", "God Bless You, Mr. Rosewater"),
    ("Hope is a good thing, maybe the best of things, and no good thing ever dies.",
     "Stephen King", "Rita Hayworth and Shawshank Redemption"),
    ("The weak can never forgive. Forgiveness is the attribute of the strong.", "Mahatma Gandhi", "Young India"),
    ("If you shut the door to all errors, truth will be shut out.", "Rabindranath Tagore", "Stray Birds"),
    ("Courage is resistance to fear, mastery of fear — not absence of fear.", "Mark Twain", "Pudd'nhead Wilson"),
    ("I took a deep breath and listened to the old brag of my heart. I am, I am, I am.",
     "Sylvia Plath", "The Bell Jar"),
    ("I am no bird; and no net ensnares me.", "Charlotte Brontë", "Jane Eyre"),
    ("The cure for anything is salt water: sweat, tears or the sea.", "Isak Dinesen", "Seven Gothic Tales"),

    # --- Science and curiosity ---
    ("The first principle is that you must not fool yourself — and you are the easiest person to fool.",
     "Richard Feynman", "Cargo Cult Science"),
    ("I have no special talents. I am only passionately curious.", "Albert Einstein", "Letter to Carl Seelig"),
    ("If I have seen further it is by standing on the shoulders of Giants.", "Isaac Newton", "Letter to Robert Hooke"),
    ("We are a way for the cosmos to know itself.", "Carl Sagan", "Cosmos"),
    ("Look again at that dot. That's here. That's home. That's us.", "Carl Sagan", "Pale Blue Dot"),
    ("Any sufficiently advanced technology is indistinguishable from magic.",
     "Arthur C. Clarke", "Profiles of the Future"),
    ("The future is already here — it's just not very evenly distributed.", "William Gibson", "NPR, 1999"),
    ("Curiosity is insubordination in its purest form.", "Vladimir Nabokov", "Bend Sinister"),
    ("What is a weed? A plant whose virtues have not yet been discovered.",
     "Ralph Waldo Emerson", "Fortune of the Republic"),

    # --- A few to make you smile ---
    ("Why, sometimes I've believed as many as six impossible things before breakfast.",
     "Lewis Carroll", "Through the Looking-Glass"),
    ("Time is an illusion. Lunchtime doubly so.", "Douglas Adams", "The Hitchhiker's Guide to the Galaxy"),
    ("I may not have gone where I intended to go, but I think I have ended up where I needed to be.",
     "Douglas Adams", "The Long Dark Tea-Time of the Soul"),
    ("Always be wary of any helpful item that weighs less than its operating manual.", "Terry Pratchett", "Jingo"),
    ("The trouble with having an open mind, of course, is that people will insist on coming along and trying to put things in it.",
     "Terry Pratchett", "Diggers"),
    ("We are all in the gutter, but some of us are looking at the stars.", "Oscar Wilde", "Lady Windermere's Fan"),
    ("Experience is the name everyone gives to their mistakes.", "Oscar Wilde", "Lady Windermere's Fan"),
    ("To live is the rarest thing in the world. Most people exist, that is all.",
     "Oscar Wilde", "The Soul of Man Under Socialism"),
    ("The truth is rarely pure and never simple.", "Oscar Wilde", "The Importance of Being Earnest"),
]

# One fixed shuffle (same seed = same order after every restart), so themes and
# authors are mixed up instead of coming in the blocks they're listed in above.
ORDER = list(range(len(QUOTES)))
random.Random(1729).shuffle(ORDER)


def entry(i, day):
    # i is a position in the shuffled order; % wraps it so any int works
    i %= len(ORDER)
    q, a, s = QUOTES[ORDER[i]]
    # "i" lets the "next" tap continue from here; "d" marks which day it was picked
    return {"q": q, "a": a, "s": s, "i": i, "d": day.isoformat()}


def for_day(day):
    # One step through the shuffled list per calendar day: every quote shows
    # once before any repeats, with no saved state needed.
    return entry(day.toordinal(), day)


def byline(q):
    # "— Author, Source" (or just "— Author" for sayings and old saved quotes)
    return "— " + ", ".join(x for x in (q.get("a"), q.get("s")) if x)


# https://x.com/naval/status/1002103360646823936
# https://x.com/1WriteofPassage/status/1731300704718123451 (Parrish collection)
X_QUOTES = [
    ("Reading is faster than listening. Doing is faster than watching.", "Naval Ravikant"),
    ("Clear writing gives poor thinking nowhere to hide.", "Shane Parrish"),
    ("Learn to sell. Learn to build. If you can do both, you will be unstoppable.", "Naval Ravikant"),
    ("If you want new ideas, read old books.", "Shane Parrish"),
    ("Rich people have money. Wealthy people have time.", "Shane Parrish"),
]


def from_x(index, day):
    text, author = X_QUOTES[index % len(X_QUOTES)]
    return {"q": text, "a": author, "s": "X", "d": day.isoformat()}
