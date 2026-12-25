// The user's text of a V1 message, from its parts; attachments and tool output never count. It has
// its own file because V1 may take every function a plugin module exports for a plugin.
export function userText(output) {
  const parts = Array.isArray(output?.parts) ? output.parts : [];
  return textOf(parts);
}
function textOf(parts) {
  return parts.filter(part => part?.type === 'text' && typeof part.text === 'string' && !part.synthetic).map(part => part.text).join('\n').slice(0, 64 * 1024);
}

// The text of the last answer of the agent. V1 gives {info: {role}, parts}; V2, {type, content}.
export function lastAnswer(messages) {
  if (!Array.isArray(messages)) return '';
  const last = messages.findLast(item => ['user', 'assistant'].includes(item?.info?.role ?? item?.type));
  if (!last || (last.info?.role ?? last.type) !== 'assistant') return '';
  const parts = last.parts ?? last.content;
  return Array.isArray(parts) ? textOf(parts) : '';
}
