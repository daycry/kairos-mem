// The first `length` characters, never with half an emoji at the end: the secret filter refuses a text
// with one, and hides the whole of it.
export const head = (text, length) => text.slice(0, length).replace(/[\ud800-\udbff]$/, '');
