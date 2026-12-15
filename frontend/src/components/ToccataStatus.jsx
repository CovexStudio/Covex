/**
 * Activation note for the covenant fork. No status dot and no "live on Kaspa" label.
 */
export default function ToccataStatus() {
  return (
    <p className="text-[15px] leading-relaxed text-[#c5cad3] light:text-slate-700">
      Activated 30 June 2026 at DAA 474,165,565. Covenant spending rules run on Kaspa. SilverScript compiles them into Kaspa Script.
    </p>
  );
}
