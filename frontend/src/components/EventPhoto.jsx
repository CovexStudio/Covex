// The photograph already stored for an event, shown when the page itself does not paint it.
export default function EventPhoto({ src }) {
  if (!src) return null;
  return (
    <div className="relative h-[340px] w-full overflow-hidden md:h-[480px]">
      <img src={src} alt="" className="absolute inset-0 h-full w-full object-cover" />
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#05050a] via-[#05050a]/20 to-[#05050a]/30" />
    </div>
  );
}
