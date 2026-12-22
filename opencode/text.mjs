// The user's text of a V1 message, from its parts; attachments and tool output never count. It has
// its own file because V1 may take every function a plugin module exports for a plugin.
export function userText(output) {
  const parts = Array.isArray(output?.parts) ? output.parts : [];
  return parts.filter(part => part?.type === 'text' && typeof part.text === 'string' && !part.synthetic).map(part => part.text).join('\n').slice(0, 64 * 1024);
}
