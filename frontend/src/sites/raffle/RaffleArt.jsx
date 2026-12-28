// Quiet, non-financial background for archived records. All values come from the record.
export default function RaffleArt({ compact = false }) {
  return (
    <svg className={compact ? 'rf-art rf-art-compact' : 'rf-art'} viewBox="0 0 640 280"
      preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
      <g fill="none" stroke="currentColor" strokeWidth="1">
        <path d="M-40 15 105 99 40 136 120 182-40 274M-12 233 62 190 6 157-42 184" />
        <path d="M718 226 548 128 620 86 510 22 610-36M674 5 576 62 652 106" />
        <path d="M40 136V58L-42 10M105 99V34L32-8M548 128V196L702 285M620 86V182L676 214" />
      </g>
    </svg>
  );
}
