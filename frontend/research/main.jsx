import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link } from 'react-router-dom';
import Research from './Research.jsx';

createRoot(document.getElementById('root')).render(<BrowserRouter>
  <header className="lab-header"><Link to="/">Offline research</Link><span>Fictional credits</span></header>
  <Research/>
</BrowserRouter>);
