// RaffleArt.jsx - the New Years Raffle cover: a midnight sky, fireworks, a golden ticket and a 2027 glow.
export default function RaffleArt({ compact = false }) {
  const bursts = [
    { x: 92, y: 70, r: 46, c: '#ffd36e', d: '0s' },
    { x: 318, y: 58, r: 54, c: '#ff7ac3', d: '1.1s' },
    { x: 222, y: 40, r: 32, c: '#8fe9ff', d: '2.2s' },
    { x: 360, y: 150, r: 30, c: '#ffd36e', d: '0.6s' },
    { x: 40, y: 160, r: 26, c: '#b99bff', d: '1.7s' },
  ];
  const rays = Array.from({ length: 12 }, (_, i) => i * 30);
  return (
    <svg className={`rf-art${compact ? ' rf-art-compact' : ''}`} viewBox="0 0 400 250" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <defs>
        <linearGradient id="rfSky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#050821" />
          <stop offset="0.6" stopColor="#141c4d" />
          <stop offset="1" stopColor="#3a1f5c" />
        </linearGradient>
        <linearGradient id="rfGold" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#fff1b8" />
          <stop offset="0.45" stopColor="#f5c25a" />
          <stop offset="1" stopColor="#b9801f" />
        </linearGradient>
        <radialGradient id="rfGlow" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stopColor="#ffd36e" stopOpacity="0.55" />
          <stop offset="1" stopColor="#ffd36e" stopOpacity="0" />
        </radialGradient>
      </defs>
      <rect width="400" height="250" fill="url(#rfSky)" />
      {Array.from({ length: 40 }, (_, i) => (
        <circle key={`s${i}`} className="rf-star" cx={(i * 97) % 400} cy={(i * 53) % 170} r={i % 5 === 0 ? 1.4 : 0.8} fill="#fff" style={{ animationDelay: `${(i % 7) * 0.4}s` }} />
      ))}
      {bursts.map((b, k) => (
        <g key={k} className="rf-burst" style={{ animationDelay: b.d, transformOrigin: `${b.x}px ${b.y}px` }}>
          {rays.map((a) => (
            <line key={a} x1={b.x} y1={b.y} x2={b.x + b.r * Math.cos((a * Math.PI) / 180)} y2={b.y + b.r * Math.sin((a * Math.PI) / 180)} stroke={b.c} strokeWidth="2" strokeLinecap="round" />
          ))}
          {rays.map((a) => (
            <circle key={`d${a}`} cx={b.x + b.r * 1.12 * Math.cos(((a + 15) * Math.PI) / 180)} cy={b.y + b.r * 1.12 * Math.sin(((a + 15) * Math.PI) / 180)} r="2.2" fill={b.c} />
          ))}
        </g>
      ))}
      <ellipse cx="200" cy="175" rx="150" ry="70" fill="url(#rfGlow)" />
      <g className="rf-ticket" transform="translate(112 128) rotate(-8)">
        <path d="M0 0 H176 a10 10 0 0 0 0 20 V54 a10 10 0 0 0 0 20 V88 H0 V74 a10 10 0 0 0 0 -20 V20 a10 10 0 0 0 0 -20 Z" fill="url(#rfGold)" stroke="#fff6cf" strokeWidth="1.5" />
        <line x1="128" y1="6" x2="128" y2="82" stroke="#8a5a12" strokeWidth="1.5" strokeDasharray="4 4" />
        <text x="64" y="40" textAnchor="middle" fontFamily="Georgia, 'Times New Roman', serif" fontSize="26" fontWeight="700" fill="#4a2c05">2027</text>
        <text x="64" y="62" textAnchor="middle" fontFamily="Georgia, serif" fontSize="12" letterSpacing="3" fill="#5c3a0a">ADMIT ONE</text>
        <text x="152" y="50" textAnchor="middle" fontFamily="Georgia, serif" fontSize="15" fontWeight="700" fill="#4a2c05">10</text>
        <text x="152" y="64" textAnchor="middle" fontFamily="Georgia, serif" fontSize="12" fill="#5c3a0a">KAS</text>
      </g>
      {Array.from({ length: 26 }, (_, i) => (
        <rect key={`c${i}`} className="rf-confetti" x={(i * 61) % 400} y={-10} width="5" height="9" rx="1.5" fill={['#ffd36e', '#ff7ac3', '#8fe9ff', '#b99bff', '#ffffff'][i % 5]} style={{ animationDelay: `${(i % 9) * 0.55}s`, animationDuration: `${5 + (i % 4)}s` }} />
      ))}
    </svg>
  );
}
