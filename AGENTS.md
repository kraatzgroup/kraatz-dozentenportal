# Projekt-Hinweise

## Verifizierung

- Geänderte Frontend-Dateien gezielt linten: `npx eslint <datei>`
- Build prüfen: `npm run build`
- Der globale `npm run lint` kann wegen bereits bestehender Fehler in anderen Dateien fehlschlagen.

## Netlify-Deploys

Bei manuellen Produktions-Deploys von diesem Rechner nicht `netlify deploy --prod --dir=dist` ohne `--no-build` verwenden. Der lokale Netlify-Build kann Supabase-Env-Werte maskiert in das Client-Bundle schreiben, wodurch die App leer bleibt (`Failed to construct 'URL': Invalid URL`).

Sicherer Ablauf für manuelle Deploys:

```bash
npm run build
netlify deploy --prod --dir=dist --no-build
```

Nach dem Deploy prüfen, dass das produktive `index-*.js` keine maskierten Werte wie `****************e.co` enthält.
