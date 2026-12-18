// An illustration of the same spending rule viewed at three stages. It never
// represents chain data or a pending action. Keep the live DAG control intact.
export default function CovenantDiagram() {
  return (
    <svg className="cx-diagram" viewBox="0 0 560 390" fill="none" aria-hidden="true" focusable="false">
      <defs>
        <pattern id="cx-dot" width="17" height="17" patternUnits="userSpaceOnUse">
          <circle cx="2" cy="2" r="1" fill="#709e95" opacity=".34" />
        </pattern>
        <linearGradient id="cx-face" x1="0" x2="1" y1="0" y2="1">
          <stop stopColor="#205950" /><stop offset="1" stopColor="#071816" />
        </linearGradient>
        <linearGradient id="cx-lip">
          <stop stopColor="#163b36" /><stop offset=".5" stopColor="#27685a" /><stop offset="1" stopColor="#0d2826" />
        </linearGradient>
        <g id="cx-slab" strokeLinejoin="round">
          <path d="M-145 0v15q0 5 7 9L-8 90q8 4 16 0l130-66q7-4 7-9V0" fill="url(#cx-lip)" stroke="#569288" />
          <path d="M-138-8L-8-74Q0-78 8-74L138-8Q152 0 138 8L8 74Q0 78-8 74L-138 8Q-152 0-138-8Z" fill="url(#cx-face)" stroke="currentColor" strokeWidth="1.5" />
          <path d="M-125 24 0 88l125-64" stroke="currentColor" opacity=".6" />
          <path d="M-130 13l18 9" stroke="#adffeb" strokeWidth="3" strokeLinecap="round" />
        </g>
      </defs>
      <rect x="14" y="12" width="532" height="360" fill="url(#cx-dot)" />
      <g stroke="#47978b" strokeWidth="1.5">
        <path d="M20 181h80l64-33m-144 69h64l77 40m235-128 67-35h70M395 257l61 31h77" />
        <path d="M18 146h40l30 17h42m311 56h54l40-21M411 192l49-25h72" strokeDasharray="4 6" />
        {[ [20,181],[20,217],[533,94],[533,288],[460,167],[84,217] ].map(([x,y]) =>
          <circle key={x+'-'+y} cx={x} cy={y} r={4} fill="#0d201e" stroke="#77e6ce" />)}
      </g>
      <g transform="translate(280 263)" color="#428b7d"><use href="#cx-slab" /></g>
      <g transform="translate(280 198)" color="#4ee0c3"><use href="#cx-slab" /></g>
      <g transform="translate(280 133)" color="#8bffe3">
        <use href="#cx-slab" />
        <path d="M-96 0 0-49 96 0 0 49Z" stroke="#599b8d" strokeDasharray="3 5" />
        <path d="M-36 0 -12-18 0-12-16 0 0 12-12 18ZM36 0 12-18 0-12 16 0 0 12 12 18Z" fill="#82ffe2"/>
        <path d="M-6 21 6-21" stroke="#92ffdf" strokeWidth="5" strokeLinecap="round"/>
      </g>
    </svg>
  );
}
