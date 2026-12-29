// The full value stays selectable when the browser refuses clipboard access.
// Keep it in the requesting panel, separate from transient notifications.
export default function ManualCopy({ text, label = 'Value' }) {
  const multiline = text.includes('\n') || text.length > 40;
  const field = {
    className: 'ide-input ide-mono', readOnly: true, spellCheck: false, value: text,
    'aria-label': label,
    onFocus: event => event.currentTarget.select(),
    onClick: event => {
      const input = event.currentTarget;
      if (input.selectionStart === input.selectionEnd) input.select();
    },
  };
  return (
    <label className="ide-field">
      <span role="status">Clipboard unavailable. Select and copy the text below.</span>
      {multiline ? <textarea {...field} rows={text.includes('\n') ? 5 : 3} /> : <input {...field} type="text" />}
    </label>
  );
}
