import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from scripts.route_inventory import api, registrations


class Inventory(unittest.TestCase):
    def test_chains_and_handler_comments(self):
        src = '''pub(crate) fn routes() -> Router {
    // .route("/omitted", post(retired))
    Router::new().route(
        "/example", get(read).post(save).layer(cap(1)))
        .route("/next", post(crate::handler))
}
'''
        self.assertEqual(list(registrations(src)), [
            ('/example','get','read','routes'),('/example','post','save','routes'),
            ('/next','post','crate::handler','routes')])
        with self.assertRaises(ValueError):
            list(registrations(src.replace('get(read).post(save)','opaque()')))

    def test_wrapped_merge_keeps_only_the_selected_router_public(self):
        with TemporaryDirectory() as root:
            src = Path(root)/'backend/src'
            src.mkdir(parents=True)
            (src/'main.rs').write_text('''fn app_router() -> Router {
    Router::new()
        // .merge(data::hidden_routes())
        .merge(
            data::routes()
                .layer(Extension(db.clone())),
        )
}
''')
            (src/'data.rs').write_text('''pub fn routes() -> Router {
    Router::new().route("/example", get(read).post(save))
}
pub fn hidden_routes() -> Router {
    Router::new().route("/hidden", get(hidden))
}
''')
            rows = api(root, ['backend/src/main.rs', 'backend/src/data.rs'])
            self.assertEqual([(r['path'], r['method'], r['surface'], r['test_isolated'])
                              for r in rows], [
                ('/example', 'GET', 'api', False),
                ('/example', 'POST', 'api', True),
                ('/hidden', 'GET', 'unmounted', True),
            ])

    def test_real_separation(self):
        root=Path(__file__).resolve().parents[1]
        rows=api(root,[str(p.relative_to(root)) for p in (root/'backend/src').rglob('*.rs')])
        public={(r['method'],r['path']): r for r in rows if r['surface']=='api'}
        self.assertEqual(len(public), sum(r['surface']=='api' for r in rows))
        self.assertTrue(public['POST','/platform/projects']['test_isolated'])
        self.assertIn(('GET','/platform/projects'),public)
        self.assertIn(('POST','/platform/catalog'),public)
        self.assertTrue(public['POST','/events/templates/:kind/prepare-join']['retired_guard'])
        self.assertFalse(any('zkmarket' in url or url=='/t/:id' for _,url in public))
        self.assertNotIn(('GET','/subscriptions'),public)
        self.assertIn(('HEAD','/dotk/*path'),public)
