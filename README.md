# Live Edits: streaming with stream-source on virtual threads

Watch every edit on a Wikipedia as it happens. A Spring Boot app reads the public Wikimedia event stream and passes one wiki's edits on to your browser.

The point is how it streams. There's no `Flux` and no callbacks. A [stream-source](https://github.com/spring-projects-experimental/stream-source) `Source` gives you a plain blocking loop, and virtual threads make that loop cheap.

![The Live Edits page streaming English Wikipedia edits](images/live-edits.jpg)

## Tested with

Java 25 (built and run on JDK 26), Spring Boot 4.2.0, stream-source 0.8.0.

## What you need

- JDK 25 or later
- An internet connection. The edits come from `stream.wikimedia.org`, which is public and needs no API key.

## Run it

```bash
./mvnw spring-boot:run
```

The app starts on port 8080.

## Try it

Open http://localhost:8080, pick a wiki, and press **Start**. The status reads **Connecting…** until the first edit arrives, then **Live**. Press **Stop** to end the stream.

Or stream from the terminal:

```bash
curl -N "http://localhost:8080/edits?wiki=enwiki"
```

Each edit arrives as a Server-Sent Event:

```text
data: {"wiki":"enwiki","title":"Talk:2015 FIVB Volleyball Women's Club World Championship squads","user":"Eggcalledted","bot":false,"type":"edit","sizeChange":30,"url":"https://en.wikipedia.org/wiki/Talk:2015_FIVB_Volleyball_Women%27s_Club_World_Championship_squads"}
```

The `wiki` parameter takes any Wikimedia wiki id, such as `dewiki` or `wikidatawiki`. It defaults to `enwiki`.

## Where to look

- [EditController.java](src/main/java/dev/danvega/liveedits/EditController.java): the `while (edits.receiveNext())` loop that runs on the request's virtual thread and writes each edit to the browser.
- [WikipediaClient.java](src/main/java/dev/danvega/liveedits/WikipediaClient.java): builds a `Source<Edit>` with `SourceTask.fromProducer`. The producer is a lambda that opens the connection, reads one edit per line, and sends each edit into the sink. It asks Wikimedia for `application/json`, which sends one edit per line instead of Server-Sent Events.

## Good to know

- **Cleanup comes from `try`-with-resources.** When the browser leaves, the next write fails. The `try` block exits, the Source closes, and the app closes its connection to Wikipedia. The app only notices on the next write, so on a quiet wiki this can take a moment.
- **Two virtual threads per stream.** Virtual threads are on with `spring.threads.virtual.enabled: true` in [application.yaml](src/main/resources/application.yaml). The request thread runs your loop. The producer runs on a second virtual thread that `SourceTask` starts. A queue of up to 128 edits sits between them. Both threads block, and that's cheap on virtual threads.
- **One upstream connection per browser.** Every `/edits` request opens its own connection to Wikimedia and filters it by wiki.
- **The `RestClient.Builder` comes from `spring-boot-starter-restclient`.** In Spring Boot 4 the web starter doesn't include it. Without that starter, the app fails at startup because no `RestClient.Builder` bean exists.
- **stream-source is experimental.** Spring Initializr lists it as "Stream Source [Experimental]" and adds only the core library. There's no Spring Boot auto-configuration, so `WikipediaClient` reads the stream itself.
- **If the page says "Couldn't connect",** the app couldn't reach Wikimedia. Check the server log. `Network is unreachable` means the machine's network dropped. Press **Start** to try again.
- **Wikimedia closes every connection after 15 minutes.** The browser reconnects on its own, and the status shows **Reconnecting…** for a moment. `curl` just stops.
- **The data is live and unfiltered.** Titles come straight from Wikipedia, so anything can show up.
- `./mvnw test` checks that the app starts. To see the streaming, run the app.
