// One word of a page title stays Kaspa green. The rest keeps the title color.
export default function GreenWord({ text }) {
  const value = String(text ?? '');
  const match = value.match(/^(.*?)(\S+)(\s*)$/);
  if (!match) return value;
  const [, head, token, endSpace] = match;
  const split = token.match(/^([^.,!?;:]+)([.,!?;:]*)$/);
  const word = split ? split[1] : token;
  const punct = split ? split[2] : '';
  return (
    <>
      {head}
      <span className="text-kaspa-green light:text-teal-700">{word}</span>
      {punct}{endSpace}
    </>
  );
}
