# Frontend

The covex.studio site. React and Vite. Build (`/sandbox`) compiles a covenant. Studio binds a page to a coin. Explore reads the index. The hosted wallet is a separate origin and is built from `../wallet/web`.

```bash
npm ci
npm test
npm run build
```

`prebuild` also writes the cold-recovery file. That built HTML is gitignored here. The public copy people save is the [covex-recovery](https://github.com/CovexStudio/covex-recovery) repository.
