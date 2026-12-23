// Where the reader lives. Set these in .env; the defaults are the author's.
//   READER_TIMEZONE  an IANA name such as Europe/London or America/New_York
//   READER_COUNTRY   used in AI prompts, e.g. for examples and business ideas
export const TIMEZONE = process.env.READER_TIMEZONE || 'Asia/Kolkata';
export const COUNTRY = process.env.READER_COUNTRY || 'India';
