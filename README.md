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

Open http://localhost:8080, pick a wiki, and press **Start**. Edits show up within a few seconds. Press **Stop** to end the stream.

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
- [EditSource.java](src/main/java/dev/danvega/liveedits/EditSource.java): a `Source<Edit>` built on `AbstractSource`. It reads the upstream event stream one event at a time and closes the connection when the Source closes.
- [WikipediaClient.java](src/main/java/dev/danvega/liveedits/WikipediaClient.java): opens the stream with `RestClient` and keeps the response open for the Source.

## Good to know

- **Cleanup comes from `try`-with-resources.** When the browser leaves, the next write fails. The `try` block exits, the Source closes, and the app closes its connection to Wikipedia. The log shows `Closing the connection to Wikipedia`. The app only notices on the next write, so on a quiet wiki this can take a moment.
- **Virtual threads are on** with `spring.threads.virtual.enabled: true` in [application.yaml](src/main/resources/application.yaml). Each open stream holds one request thread for as long as it runs. That's fine with virtual threads.
- **One upstream connection per browser.** Every `/edits` request opens its own connection to Wikimedia and filters it by wiki.
- **stream-source is experimental.** Spring Initializr lists it as "Stream Source [Experimental]" and adds only the core library. There's no Spring Boot auto-configuration, so the app parses the event stream itself in `EditSource`.
- **The data is live and unfiltered.** Titles come straight from Wikipedia, so anything can show up.
- Run `./mvnw test` for the tests. They parse a sample event stream and need no network.
