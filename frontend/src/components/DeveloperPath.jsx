// The path from a script to a working site, in the order a first-time developer
// meets it. Plain statements of what each step does and does not do. Nothing here
// signs, fetches, or sends KAS.
export const DEVELOPER_PATH = Object.freeze([
  {
    id: 'compile',
    title: 'Compile',
    body: 'Write the covenant in SilverScript on Build and compile it. The compiler returns the redeem script and the lock address it hashes to. Compiling does not lock KAS, and Build does not fund a compiled script.',
  },
  {
    id: 'fund',
    title: 'Fund',
    body: 'A coin exists once a payment to that lock address confirms. That payment comes from your own wallet. Covex does not send it.',
  },
  {
    id: 'read',
    title: 'Read',
    body: 'The node reports the coin: amount, address, covenant id, script hash. A block on your page shows only what the node returned. An empty read stays empty.',
  },
  {
    id: 'successor',
    title: 'Build the successor',
    body: 'A covenant that carries state names its next output, and your script decides what that output must hold. The wallet request block shows the next output handNextOutput builds, or says why there is none. It never invents state bytes.',
  },
  {
    id: 'wallet',
    title: 'Wallet',
    body: 'The person spending signs in their own wallet. Covex holds no keys, does not sign, and does not send KAS.',
  },
  {
    id: 'page',
    title: 'Page',
    body: 'Once the covenant is funded, or claimed with the wallet that created it, Open in Studio builds its interface from the entries the script declares. The page is kept on this device.',
  },
]);

export default function DeveloperPath({ className = '', open = false }) {
  return (
    <details className={`covex-developer-path rounded-2xl border border-white/10 bg-[#0c0e14] ${className}`} open={open} data-developer-path>
      <summary className="flex min-h-11 cursor-pointer items-center px-4 text-[14px] font-semibold text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-[#49eacb]">
        From script to interface, step by step
      </summary>
      <ol className="space-y-3 px-4 pb-4 pt-1">
        {DEVELOPER_PATH.map((step, index) => (
          <li key={step.id} className="flex gap-3">
            <span className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-[#49eacb]/50 font-mono text-[12px] text-[#49eacb]" aria-hidden="true">{index + 1}</span>
            <p className="min-w-0 text-[14px] leading-relaxed text-[#f7f8fa]">
              <strong className="font-semibold text-white">{step.title}.</strong> {step.body}
            </p>
          </li>
        ))}
      </ol>
    </details>
  );
}
