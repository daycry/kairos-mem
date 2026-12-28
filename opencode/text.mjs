// The text of the last answer of the agent, from the messages of a session ({type, content}). What it thinks and what its
// tools give never count.
export function lastAnswer(messages) {
  if (!Array.isArray(messages)) return '';
  const last = messages.findLast(item => ['user', 'assistant'].includes(item?.type));
  if (last?.type !== 'assistant' || !Array.isArray(last.content)) return '';
  return last.content.filter(part => part?.type === 'text' && typeof part.text === 'string').map(part => part.text).join('\n').slice(0, 64 * 1024);
}
