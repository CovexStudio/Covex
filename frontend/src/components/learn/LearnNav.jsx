import { useEffect, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import '../../styles/learn.css';

// Docs routes. The in-page pill bar was removed (t188u); the header Docs menu covers those links.
export const LEARN_PAGES = Object.freeze([
  ['/readme', 'How Covex works'],
  ['/about', 'About Covex'],
  ['/kaspa', 'What is Kaspa'],
  ['/whitepaper', 'Whitepaper'],
  ['/opcodes', 'Opcodes'],
  ['/developers', 'Developer API'],
  ['/roadmap', 'Roadmap'],
  ['/treasury', 'Placement payments'],
  ['/recover', 'Recover funds'],
]);

const LEARN_SET = new Set(LEARN_PAGES.map(([to]) => to));

export function isLearnPath(pathname) {
  return LEARN_SET.has(String(pathname || '').replace(/\/+$/, '') || '/');
}

function Progress() {
  const bar = useRef(null);
  useEffect(() => {
    let raf = 0;
    const paint = () => {
      raf = 0;
      const doc = document.documentElement;
      const max = Math.max(1, doc.scrollHeight - window.innerHeight);
      const p = Math.min(1, Math.max(0, window.scrollY / max));
      if (bar.current) bar.current.style.transform = `scaleX(${p})`;
    };
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(paint); };
    paint();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => { cancelAnimationFrame(raf); window.removeEventListener('scroll', onScroll); window.removeEventListener('resize', onScroll); };
  }, []);
  return <div className="lx-progress" aria-hidden="true"><span ref={bar} /></div>;
}

export default function LearnNav() {
  const { pathname } = useLocation();
  const path = String(pathname || '').replace(/\/+$/, '') || '/';
  if (!isLearnPath(path)) return null;
  return <Progress />;
}
