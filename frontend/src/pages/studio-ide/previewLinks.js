import { pageFromParam, paramFromPage } from '../../lib/platform/sitePages.js';
import { shareLink, shareEventCard } from '../../lib/platform/siteRoute.js';

export function previewLinks({ origin, id, image, current, notify }) {
  const link = ({ page, params, card }) => ({
    url: id ? shareLink(origin, id, '', page == null ? paramFromPage(current().page) : pageFromParam(page), params) : '',
    ...(card === true && id ? { image } : {}),
  });
  return {
    'page.link': async request => link(request),
    'page.share': async options => {
      const card = link({ params:current().params, card:true });
      const result = await shareEventCard({ image:'', ...card }, options, message =>
        notify(id ? 'Could not copy the link. Open the published event to share it.' : message));
      if (result.copied) notify('Copied the event address.');
      return result;
    },
  };
}
