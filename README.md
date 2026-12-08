# Tempo Match

Scegli un brano: Tempo Match trova musica con lo stesso BPM tra artisti simili, te la fa ascoltare in anteprima e la salva in una playlist Spotify.

Web app statica: HTML, CSS e JavaScript, senza backend e senza dipendenze.

## Come funziona

1. **Ricerca e BPM** — Spotify non fornisce più il BPM alle nuove app (l'endpoint `audio-features` è stato chiuso a novembre 2024), quindi il tempo arriva dall'[API pubblica di Deezer](https://developers.deezer.com/api), che espone il campo `bpm` su ogni brano.
2. **Candidati** — di default: artisti correlati (`/artist/{id}/related`), i loro brani più ascoltati e il "radio" dell'artista di partenza. In alternativa puoi scegliere tu gli artisti in cui cercare (campo con autocompletamento) e, se vuoi, aggiungerci anche quelli simili. Remaster ed edit dello stesso brano vengono scartati.
3. **Filtro** — tiene i brani entro la tolleranza scelta. Se lo attivi, considera compatibili anche mezzo e doppio tempo (70 BPM ↔ 140 BPM).
4. **Spotify** — login con Authorization Code + PKCE, direttamente dal browser. Ogni brano viene cercato su Spotify tramite **ISRC** (con titolo e artista come ripiego), poi viene creata una playlist privata.

5. **Segui Spotify** — ogni 6 secondi legge il brano che stai ascoltando su qualsiasi dispositivo (`/me/player/currently-playing`), lo cerca su Deezer (`/track/isrc:…`, con titolo e artista come ripiego) e rifà la ricerca col suo BPM. Il pulsante **+** su ogni risultato mette il brano in coda su Spotify.
6. **Auto-DJ** — se attivo, a ogni cambio di brano mette in coda il risultato più vicino al tempo, saltando quelli già ascoltati o già in coda. La playlist si costruisce da sola, mantenendo il ritmo.

Dettagli tecnici:
- Deezer non abilita CORS: le chiamate passano via JSONP, distanziate per rispettare il limite di 50 richieste ogni 5 secondi.
- C'è un pulsante **Tap** per misurare il BPM a mano quando Deezer non lo conosce.

## Avvio in locale

```bash
python3 -m http.server 8790 --bind 127.0.0.1
```

Poi apri http://127.0.0.1:8790. Spotify accetta `127.0.0.1` come redirect, ma non `localhost`.

Ricerca, BPM e anteprime funzionano anche senza configurare Spotify.

## Collegare Spotify

1. Vai su https://developer.spotify.com/dashboard → **Create app**, e seleziona *Web API*.
2. Aggiungi le **Redirect URI**, con lo slash finale:
   - `http://127.0.0.1:8790/`
   - l'URL di produzione, ad es. `https://<utente>.github.io/tempo-match/`
3. Copia il **Client ID** in `config.js`. Non serve un client secret: con PKCE non si usa.
4. In *User Management* aggiungi l'email Spotify di chi deve poter salvare playlist.

> Le app Spotify in *development mode* funzionano solo per gli utenti aggiunti a mano (pochi posti). Per una demo pubblica va bene così: chiunque può cercare, ascoltare le anteprime e aprire i brani su Spotify (link di ricerca, senza login). Solo gli utenti abilitati salvano playlist, usano "Segui Spotify" e la coda. Chi non è abilitato vede un messaggio "beta su invito". Con `inviteContact` in `config.js` puoi aggiungere un link per chiedere l'accesso.

## Pubblicazione su GitHub Pages

```bash
git init && git add . && git commit -m "Tempo Match"
gh repo create tempo-match --public --source . --push
gh api repos/{owner}/tempo-match/pages -X POST -f "source[branch]=main" -f "source[path]=/"
```

Dopo un minuto è online su `https://<utente>.github.io/tempo-match/`. Ricordati di aggiungere questo URL alle Redirect URI su Spotify.

## Limiti noti

- Mettere in coda (pulsante + e Auto-DJ) richiede **Spotify Premium** e un dispositivo attivo. Leggere il brano in ascolto funziona anche con l'account gratuito.
- "Segui Spotify" funziona finché la pagina è aperta. In una scheda in background il browser può rallentare il controllo, fino a una volta al minuto.

- Non tutti i brani hanno il BPM su Deezer: quelli senza vengono ignorati.
- Il BPM di Deezer è una stima automatica e a volte è sbagliato di mezzo o doppio tempo. Per questo esiste l'opzione relativa.
