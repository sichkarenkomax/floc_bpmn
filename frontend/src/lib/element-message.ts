/** Достаёт id элемента из текста ошибки вида «... 'Activity_0ff3xox'». */
export function elementIdFromMessage(message: string): string | null {
  const match = message.match(/[«'`"]([A-Za-z_][\w.-]*)[»'`"]/);
  return match?.[1] ?? null;
}
