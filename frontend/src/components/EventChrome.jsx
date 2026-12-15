import { useCallback, useLayoutEffect, useState } from 'react';
import SiteTerminal from './SiteTerminal.jsx';
import { useHostedSiteChrome } from '../lib/hostedSiteChrome.js';

// One Details sheet for event routes that are not /covenant/:id.
// Covenant pages keep their own mount. This does not add a second Explore button.
export default function EventChrome({
  covenant,
  indexedOnly = false,
  emptyCoin = false,
  lockedKas = null,
}) {
  const { setSiteDetails } = useHostedSiteChrome();
  const [open, setOpen] = useState(false);
  const onOpen = useCallback(() => setOpen((v) => !v), []);
  useLayoutEffect(() => {
    setSiteDetails({ open, onOpen });
    return () => setSiteDetails(null);
  }, [open, onOpen, setSiteDetails]);
  return (
    <SiteTerminal
      hideDock
      open={open}
      onOpenChange={setOpen}
      covenant={covenant}
      indexedOnly={indexedOnly}
      emptyCoin={emptyCoin}
      lockedKas={lockedKas}
      lockedVerified={lockedKas != null}
    />
  );
}
