import { createContext, useContext, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import DetailsSheet from './DetailsSheet.jsx';
import { DetailsPlacement } from './detailsState.js';

// Only public route categories enter this table. Never copy a URL, query,
// editor buffer, wallet identifier or creator-controlled markup into the text.
const pages = {
  '/': ['Explore Covex', 'Start a project locally or open the event directory. A listing is supplied by its creator. Its position does not verify its rules or its balance.', '/explore', 'Browse events'],
  '/explore': ['Explore', 'Placement and the selected sort affect listing order. Check the balance reading and its timestamp on the event itself. An unchecked balance is unknown. A closing date does not prove settlement.', '/pricing', 'Compare placement'],
  '/pricing': ['Storage and placement', 'Storage is shared across the events of one wallet. Paid tiers also change placement in Explore. Selecting a paid plan rechecks the price and duration. If the quote changes or expires, review the new terms before paying. Renewal is manual. A network fee is separate from the plan price.', '/readme', 'Read the guide'],
  '/studio': ['Studio projects', 'Open a local draft or import a copy. Export a backup before clearing browser data. Saving a draft keeps it on this device.', '/readme', 'Project guide'],
  '/build': ['Build', 'Choose the rules and compile the current source. A preview is local. Check the compiler result again after editing, then compare the funding terms before continuing.', '/opcodes', 'Instruction reference'],
  '/sandbox': ['Covenant workspace', 'Review the source, compiler result and simulated spend for the current inputs. A successful simulation does not confirm a transaction.', '/opcodes', 'Instruction reference'],
  '/design': ['Logic Studio', 'Inspect the spending paths and compile their source. Test each path in simulation and compare the results before funding.', '/studio', 'Studio projects'],
  '/studio/publish': ['Publishing', 'Review the selected project, its source and storage allowance. A local copy and a public version can differ.', '/pricing', 'Storage and placement'],
  '/studio/manage': ['Published events', 'Review the public version and the wallet that controls changes. A private edit does not replace the version visitors see.', '/studio', 'Studio projects'],
  '/studio/my-covenants': ['My Covex', 'These records depend on the selected account. Compare the output and spending rules with an independent reading before taking action.', '/recover', 'Recovery'],
  '/studio/games': ['Games', 'Check the participants, the current turn and the conditions for settlement before joining a match.', '/risk', 'Read the risks'],
  '/activity': ['Activity', 'Local reminders and pending requests are separate from chain confirmations. Look up an interrupted transaction before trying again.', '/recover', 'Review recovery options'],
  '/address': ['Address activity', 'If the index cannot be read, the balance is unknown. A subtotal, when available, counts each script address once across the loaded records. Check the latest outputs before relying on it.', '/explore', 'Explore events'],
  '/recover': ['Recovery', 'Match the transaction and output index to your saved record. Verify the destination, amount and network fee independently. Never paste recovery words into an event.', '/readme', 'Recovery guidance'],
  '/cosign': ['Shared approval', 'Compare every input, destination and change output with the request you received. Collecting signatures is separate from network confirmation.', '/risk', 'Review transaction risks'],
  '/developers': ['Developer reference', 'The console shows example requests and responses. A challenge is a request for proof of ownership. It cannot change a profile by itself.', '/opcodes', 'Instruction reference'],
  '/roadmap': ['Roadmap', 'The roadmap distinguishes available features, work in progress and longer-term research. Protocol-dependent changes have no activation date here.', '/opcodes', 'Check instruction support'],
  '/opcodes': ['Instruction reference', 'Check the support level and target network for each instruction before using it. A compiled example alone does not establish mainnet support.', '/roadmap', 'Development roadmap'],
  '/treasury': ['Treasury', 'Compare the published address and the time of the balance reading. A missing reading is different from a zero balance.', '/developers', 'Read the API reference'],
  '/kaspa': ['Kaspa', 'This introduction explains the network behind Covex. Check the supported script instructions separately when designing a covenant.', '/opcodes', 'Instruction reference'],
  '/readme': ['Product guide', 'The guide covers building, reviewing and recovering a covenant. For an individual event, inspect its own spending rules and evidence.', '/risk', 'Review risks'],
  '/about': ['About Covex', 'Covex provides tools for creating and inspecting covenants on Kaspa. Review the rules of each event independently.', '/readme', 'Product guide'],
  '/whitepaper': ['Technical overview', 'The paper describes the design. Compare it with the current instruction reference and product behavior before relying on a particular capability.', '/opcodes', 'Instruction reference'],
  '/terms': ['Terms of use', 'Review the responsibilities of creators and participants together with the limits of the software.', '/risk', 'Risk disclosure'],
  '/risk': ['Risk disclosure', 'Consider the spending conditions, deadlines and recovery requirements before funding. An event description can differ from its script.', '/terms', 'Terms of use'],
  '/privacy': ['Privacy', 'Local browser data, public chain records and data seen by an event have different visibility. Review each before sharing personal information.', '/terms', 'Terms of use'],
};

function describePage(path) {
  path = path.replace(/\/+$/, '') || '/';
  if (pages[path]) return pages[path];
  if (path.startsWith('/address/')) return pages['/address'];
  if (/^\/(?:studio\/[csp]\/|covenant\/[^/]+$|embed\/)/.test(path))
    return ['Event record', 'Use the published record to verify the creator, spending rules and remaining outputs. If the record is unavailable, the balance and settlement are unknown.', '/recover', 'Review recovery options'];
  if (path.startsWith('/studio/') || path.endsWith('/studio'))
    return ['Studio workspace', 'The preview shows the selected draft. Check the current compile result before changing the published version. Export a local backup to keep the project portable.', '/readme', 'Project guide'];
  return ['Page unavailable', 'This address does not identify a current view. Check the original link or return to the event directory.', '/explore', 'Browse events'];
}

export function PageInfo({ path }) {
  const [name, text, to, label] = describePage(path);
  return <article className="cxd-reference">
    <h3>{name}</h3>
    <p>{text}</p>
    <Link to={to}>{label}</Link>
  </article>;
}

// Keep one dialog owner mounted during lazy route resolution. A workspace
// may replace the sheet body without replacing the button that holds focus.
const DetailsContent = createContext(null);

export function DetailsProvider({children}) {
  const [slot, setSlot] = useState(null);
  const [workspace, setWorkspace] = useState(null);
  const [content, setContent] = useState(null);
  const placement = useMemo(() => ({
    slot: workspace || slot, workspace, setSlot, setWorkspace, setContent,
  }), [workspace, slot]);
  return <DetailsPlacement.Provider value={placement}>
    <DetailsContent.Provider value={content}>{children}</DetailsContent.Provider>
  </DetailsPlacement.Provider>;
}

export function PageDetails({path}) {
  const {setSlot} = useContext(DetailsPlacement);
  const content = useContext(DetailsContent);
  return <div ref={setSlot} className="cx-details-slot">
    <DetailsSheet key={path} icon fallback title={content?.title}>
      {content ? content.children : <PageInfo path={path} />}
    </DetailsSheet>
  </div>;
}
