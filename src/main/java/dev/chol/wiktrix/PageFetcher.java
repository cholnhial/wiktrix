package dev.chol.wiktrix;

import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.Inet6Address;
import java.net.InetAddress;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.UnknownHostException;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Locale;
import java.util.function.Predicate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Fetches a web page for the built-in browser, so a visitor can follow a link off Wikipedia
 * without leaving Wiktrix.
 *
 * <p>This turns the server into a small proxy, so it only fetches public http(s) pages: every
 * host (and every redirect hop) is resolved and checked first, so nobody can point it at
 * localhost, the private network or a cloud metadata address. Bodies are capped and only
 * HTML comes back.
 */
@Component
class PageFetcher {

    static final int MAX_REDIRECTS = 5;
    static final int MAX_BYTES = 3 * 1024 * 1024;
    private static final Duration TIMEOUT = Duration.ofSeconds(10);
    private static final String USER_AGENT = "wiktrix/0.1 (+https://github.com/cholnhial/wiktrix)";
    private static final Pattern META_CHARSET = Pattern.compile("<meta[^>]+charset\\s*=\\s*[\"']?([\\w-]+)", Pattern.CASE_INSENSITIVE);

    private final HttpClient client;
    private final Predicate<InetAddress> allowed;
    private final boolean anyPort;

    @Autowired
    PageFetcher() {
        this(PageFetcher::isPublic, false);
    }

    /** For tests: a looser address check, and any port (a local test server isn't on 80 or 443). */
    PageFetcher(Predicate<InetAddress> allowed, boolean anyPort) {
        this.client = HttpClient.newBuilder()
                .followRedirects(HttpClient.Redirect.NEVER)   // each hop is checked by hand
                .connectTimeout(Duration.ofSeconds(5))
                .build();
        this.allowed = allowed;
        this.anyPort = anyPort;
    }

    record Page(String url, String html) {}

    /** Why a page couldn't be fetched; {@link #code} is what the browser gets back. */
    static class Failure extends Exception {
        final String code;

        Failure(String code, String message) {
            super(message);
            this.code = code;
        }
    }

    Page fetch(String address) throws Failure {
        URI uri = check(address);
        for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
            HttpResponse<InputStream> response = send(uri);
            int status = response.statusCode();
            if (status >= 300 && status < 400 && status != 304) {
                String location = response.headers().firstValue("Location")
                        .orElseThrow(() -> new Failure("unreachable", "redirect without a location"));
                close(response);
                uri = check(uri.resolve(location.trim()).toString());
                continue;
            }
            if (status >= 400) {
                close(response);
                throw new Failure("unreachable", "the site answered " + status);
            }
            String type = response.headers().firstValue("Content-Type").orElse("");
            String mime = type.split(";")[0].trim().toLowerCase(Locale.ROOT);
            if (!mime.isEmpty() && !mime.equals("text/html") && !mime.equals("application/xhtml+xml")) {
                close(response);
                throw new Failure("not-html", "not a web page (" + mime + ")");
            }
            byte[] body = read(response.body());
            return new Page(uri.toString(), new String(body, charset(type, body)));
        }
        throw new Failure("unreachable", "too many redirects");
    }

    /** A URL we're willing to fetch: public http(s), default port, no credentials. */
    URI check(String address) throws Failure {
        URI uri;
        try {
            uri = new URI(address).normalize();
        }
        catch (URISyntaxException | NullPointerException e) {
            throw new Failure("bad-url", "not a valid address");
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if (!scheme.equals("http") && !scheme.equals("https")) throw new Failure("bad-url", "only http and https pages");
        if (uri.getHost() == null || uri.getRawUserInfo() != null) throw new Failure("bad-url", "not a valid address");
        int port = uri.getPort();
        if (!anyPort && port != -1 && port != 80 && port != 443) throw new Failure("blocked", "only the standard web ports");

        String host = uri.getHost();
        if (host.startsWith("[") && host.endsWith("]")) host = host.substring(1, host.length() - 1);
        InetAddress[] addresses;
        try {
            addresses = InetAddress.getAllByName(host);
        }
        catch (UnknownHostException e) {
            throw new Failure("unreachable", "no such site");
        }
        for (InetAddress a : addresses) {
            if (!allowed.test(a)) throw new Failure("blocked", "that address is private");
        }
        return uri;
    }

    /** Public internet only: no loopback, private, link-local (cloud metadata), CGNAT or multicast. */
    static boolean isPublic(InetAddress a) {
        if (a.isLoopbackAddress() || a.isAnyLocalAddress() || a.isLinkLocalAddress()
                || a.isSiteLocalAddress() || a.isMulticastAddress()) return false;
        byte[] b = a.getAddress();
        if (a instanceof Inet6Address) {
            return (b[0] & 0xfe) != 0xfc;                                   // fc00::/7, unique local
        }
        int first = b[0] & 0xff, second = b[1] & 0xff;
        if (first == 0) return false;                                      // 0.0.0.0/8
        if (first == 100 && second >= 64 && second <= 127) return false;   // 100.64.0.0/10, carrier-grade NAT
        return true;
    }

    private HttpResponse<InputStream> send(URI uri) throws Failure {
        HttpRequest request = HttpRequest.newBuilder(uri)
                .timeout(TIMEOUT)
                .header("User-Agent", USER_AGENT)
                .header("Accept", "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1")
                .GET()
                .build();
        try {
            return client.send(request, HttpResponse.BodyHandlers.ofInputStream());
        }
        catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new Failure("unreachable", "interrupted");
        }
        catch (IOException | IllegalArgumentException e) {
            throw new Failure("unreachable", "the site didn't answer");
        }
    }

    private static byte[] read(InputStream in) throws Failure {
        try (in) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[16 * 1024];
            int n;
            while ((n = in.read(buffer)) != -1) {
                if (out.size() + n > MAX_BYTES) throw new Failure("too-large", "the page is too big");
                out.write(buffer, 0, n);
            }
            return out.toByteArray();
        }
        catch (IOException e) {
            throw new Failure("unreachable", "the connection dropped");
        }
    }

    private static void close(HttpResponse<InputStream> response) {
        try {
            response.body().close();
        }
        catch (IOException ignored) {
            // nothing to read anyway
        }
    }

    /** The Content-Type charset, else a {@code <meta charset>} near the top, else UTF-8. */
    static Charset charset(String contentType, byte[] body) {
        Matcher header = Pattern.compile("charset\\s*=\\s*\"?([\\w-]+)", Pattern.CASE_INSENSITIVE).matcher(contentType);
        if (header.find()) {
            Charset c = lookup(header.group(1));
            if (c != null) return c;
        }
        String head = new String(body, 0, Math.min(body.length, 2048), StandardCharsets.ISO_8859_1);
        Matcher meta = META_CHARSET.matcher(head);
        if (meta.find()) {
            Charset c = lookup(meta.group(1));
            if (c != null) return c;
        }
        return StandardCharsets.UTF_8;
    }

    private static Charset lookup(String name) {
        try {
            return Charset.forName(name);
        }
        catch (IllegalArgumentException e) {
            return null;
        }
    }
}
