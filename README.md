# Path of Legends

A League of Legends build calculator and optimizer in the spirit of Path of Building.
Stage 1 supports **Tahm Kench** against any enemy champion.

```bash
npm install
npm run dev        # http://localhost:5173
npm test           # engine unit tests
npm run sync-data  # refresh the game-data snapshot from the League Wiki + Data Dragon
```

- **Design:** [docs/DESIGN.md](docs/DESIGN.md). Covers architecture, extension points, and the ambiguities register.
- **Engine** (`src/engine`): content-agnostic stat resolution, damage math, combat simulator, and eHP.
- **Content** (`src/content`): champion kits, item passives, and rune effects.
- **Model** (`src/model`): evaluation, metrics, optimizer, and the Web Worker pool.
- **UI** (`src/ui`): React, with state persisted to localStorage.
