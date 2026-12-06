# Wiktrix

**Live Wikipedia edits as Matrix code rain.** Every edit to English Wikipedia falls down the screen as it happens, one column per edit, in green phosphor on black.

**▶ Live demo: [wiktrix.chol.dev](https://wiktrix.chol.dev)**

![Wiktrix in action: enter the Wiktrix, Morpheus's tip card slides in, then hovering a column unfolds it into a readable line](images/wiktrix.gif)

Wiktrix is a fork of [Dan Vega's `stream-source-live-edits`](https://github.com/danvega/stream-source-live-edits). Dan built it to demo [stream-source](https://spring.io/blog/2026/12/01/stream-source-announcement), Spring's new library for streaming with plain blocking loops on virtual threads. The backend is still his demo. The page on top is new.

## How this came about

These are exciting times. Dan Vega was just announcing stream-source on Twitter. Right now I don't know very much about it, but I imagine it's very relevant to how LLMs stream text to you. I basically skimmed it.

I was excited and wanted what Dan had done to be presented as Matrix rain, so I fired up Claude. This took me less than a day to complete, roughly 3 hours, and I was impressed with the results.

I think we can add other things, like white rabbits, and encourage people to go down the rabbit hole like Neo.

Thanks to Dan for being an amazing developer advocate and keeping us updated on all things Spring. I hope to dive deep into stream-source.

## Reading the rain

Each bright column is one live edit, read top to bottom:

```text
N  ← the article title
e
o
·
@  ← the editor
T
r
i
n
i
t
y
·
E  ← the change: always EDIT (then BOT for bot edits)
D
I
T
·
+  ← the bytes added or removed
4
2
```

- The head glyph glows white and flickers through random glyphs before it settles.
- When the column is complete, the byte count glows. Then the column fades from the top down, so the numbers go last.
- Bot edits fall in a darker green.
- The dim, mirrored glyphs in between are plain rain, as in the film.
- Hover a column to hold it: its letters unfold into a centred line you can read, with the full title and editor name. If a line is too long for the box, it scrolls in a loop. Move away and the letters snap back into the column, which carries on falling.
- Click a column to open the article on Wikipedia.
- On touch screens, tap a column to unfold it, tap it again to open the article, and tap anywhere else to fold it back.
- Only article edits fall: no talk, user or category pages, and no new pages or log entries.
- **CHANNEL** (top centre) narrows the rain. ALL EDITS is the default. Topics (Sports, Science & Tech, Politics…) and regions (Africa, Asia…) come from the topic model Wikimedia runs on every article edit, published live as `mediawiki.page_outlink_topic_prediction_change.v1`. Signals pick edits by who made them or why: reverts, newcomers, humans only. The choice goes in the URL (`?channel=sports`), so a link opens on the same channel.
- **First visit?** A tip card with a talking Morpheus slides in from the right (on phones it pops up in the middle) and tells you to hover a column's number. A pulsing cloud marks one of the numbers. He nags every 10 seconds or so until you hold your first column, then stays away for the rest of the browser session. × closes the card for now.

| Key | Does |
|-----|------|
| **Esc** | Leave the Wiktrix and go back to the entry page |
| **M** | Turn the soundtrack on or off (it starts off; the speaker button, bottom left, does the same) |
| **F** | Go back to fullscreen if you dropped out of it |

## Run it

You need JDK 25 or later and an internet connection. The edits come from `stream.wikimedia.org`, which is public and needs no API key.

```bash
make run          # or ./mvnw spring-boot:run
```

Open http://localhost:8080 and press **ENTER THE WIKTRIX**. Run `make help` to see every task.

To see the raw stream in a terminal:

```bash
make stream       # curl -N "http://localhost:8080/edits?wiki=enwiki"
```

Each edit arrives as a Server-Sent Event:

```text
data: {"wiki":"enwiki","title":"Knight (chess)","user":"MRLAZYBOB","bot":false,"type":"log","sizeChange":0,"url":"https://en.wikipedia.org/wiki/Knight_(chess)"}
```

The `wiki` parameter takes any Wikimedia wiki id, such as `dewiki` or `wikidatawiki`. It defaults to `enwiki`. The page always asks for English Wikipedia.

## Link preview

`index.html` carries Open Graph and Twitter card tags, so a shared link shows `og.png` (1200×630). The image is drawn by [scripts/og-image.html](scripts/og-image.html). To regenerate it after changing that page, run:

```bash
make og           # headless Chrome screenshots the page → src/main/resources/static/og.png
```

The tags point at `https://wiktrix.chol.dev/og.png`, because preview crawlers need an absolute URL.

## Native image

Wiktrix compiles to a single GraalVM native binary, which starts in a fraction of a second:

```bash
make native       # ./mvnw -Pnative clean native:compile → target/wiktrix
make run-native
```

`native:compile` needs **GraalVM 25.0.2 or later**. Version 25.0.1 rejects the current reachability-metadata schema. With sdkman, run `sdk use java 25.0.5.1-graal` in the shell first. Spring Boot 4's `native` profile doesn't bind native-image to `package`, so always call `native:compile`.

Only one thing needs a native hint. `EditController` writes each `Edit` record to JSON with Jackson, which uses reflection, so the controller carries `@RegisterReflectionForBinding(Edit.class)`. Everything under `static/` (page, font, soundtrack) is bundled by Spring AOT automatically.

## Deployment

`.github/workflows/deploy.yml` runs on every push to `main` and on demand. It deploys to https://wiktrix.chol.dev.

- **build:**
  - Sets up GraalVM Community 25, runs `./mvnw verify`, then runs `native:compile`.
  - Smoke-tests the binary: it fetches every static asset, checks that the soundtrack answers a byte range with 206, and reads one real edit off `/edits`. That last check proves the native build can reach Wikimedia over TLS and serialize edits.
- **deploy** (GitHub environment `Deployment`, secrets `SSH_HOST`, `SSH_USER`, `SSH_PRIVATE_KEY`):
  1. Copies the binary to `/opt/wiktrix` and swaps it in atomically. The previous binary is kept as `wiktrix.prev`.
  2. Writes `.env` with `PORT=8091` and `SERVER_ADDRESS=127.0.0.1`.
  3. Installs `deploy/wiktrix.service`, which runs as the system user `wiktrix` under a hardened unit.
  4. Appends `deploy/nginx/wiktrix.chol.dev.conf` to `/etc/nginx/sites-available/default`, but only if no `server_name wiktrix.chol.dev;` block exists yet. Later edits to that file aren't re-applied, so change the server by hand.
  5. Runs `certbot --nginx` on the first deploy.
- **nginx and SSE:** `/edits` is proxied with buffering off and a one-hour read timeout. The app also sends `X-Accel-Buffering: no`. Without both, nginx holds edits back and the rain stutters.

## Where to look

- [EditController.java](src/main/java/dev/chol/wiktrix/EditController.java): the `while (edits.receiveNext())` loop. It runs on the request's virtual thread and writes each edit to the browser. A semaphore caps how many streams run at once.
- [WikipediaClient.java](src/main/java/dev/chol/wiktrix/WikipediaClient.java): builds a `Source<Edit>` with `SourceTask.fromProducer`. The producer opens the connection, reads one edit per line, and sends each into the sink.
- [wiktrix.js](src/main/resources/static/js/wiktrix.js): the rain. It's a Canvas 2D renderer with two kinds of drops: plain mirrored rain, and edit columns laid out by `layout()`.

## Good to know

- **Cleanup comes from `try`-with-resources.** When the browser leaves, the next write fails. The `try` block exits, the Source closes, and the app closes its connection to Wikipedia. The app only notices on the next write, so this can take a moment.
- **Two virtual threads per stream.** Virtual threads are on with `spring.threads.virtual.enabled: true` in [application.yaml](src/main/resources/application.yaml). The request thread runs the loop. The producer runs on a second virtual thread that `SourceTask` starts. A queue of up to 128 edits sits between them.
- **One upstream connection per viewer.** Every `/edits` request opens its own connection to Wikimedia. To be a good citizen, `wiktrix.max-streams` (default 50) caps how many run at once. Viewers past the cap get a 503, and the page retries every 15 seconds.
- **Wikimedia closes every connection after 15 minutes.** The browser reconnects on its own. The screen shows `SIGNAL LOST. RECONNECTING` until the next edit arrives.
- **The rain can't always keep up.** On busy moments, edits queue for a free column and fall faster. If the queue grows past twice the number of columns, the oldest edits are skipped.
- **The data is live and unfiltered.** Titles come straight from Wikipedia, so anything can show up.
- **stream-source is experimental.** There's no Spring Boot auto-configuration, so `WikipediaClient` reads the stream itself.

## Credits

- [Dan Vega](https://github.com/danvega/stream-source-live-edits) wrote the original live-edits demo this is built on.
- [stream-source](https://spring.io/blog/2026/12/01/stream-source-announcement) is from the Spring team.
- [Share Tech Mono](https://fonts.google.com/specimen/Share+Tech+Mono) by Carrois Type Design, under the [SIL Open Font License](src/main/resources/static/fonts/OFL.txt).
- Edits come from the public [Wikimedia EventStreams](https://wikitech.wikimedia.org/wiki/Event_Platform/EventStreams_HTTP_Service) service.
- The soundtrack in `static/audio/` is not covered by this repository's code. Its rights belong to its owners.
