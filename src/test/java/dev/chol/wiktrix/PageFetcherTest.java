package dev.chol.wiktrix;

import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class PageFetcherTest {

    final PageFetcher strict = new PageFetcher();

    @ParameterizedTest
    @ValueSource(strings = {
            "file:///etc/passwd", "ftp://example.com/", "javascript:alert(1)", "not a url", "https://user:pw@example.com/",
    })
    void refusesAnythingButPlainHttp(String url) {
        assertThatThrownBy(() -> strict.fetch(url)).isInstanceOfSatisfying(PageFetcher.Failure.class,
                f -> assertThat(f.code).isEqualTo("bad-url"));
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "http://localhost/", "http://127.0.0.1/", "http://10.0.0.1/", "http://192.168.1.1/", "http://172.16.0.1/",
            "http://169.254.169.254/latest/meta-data/", "http://[::1]/", "http://[fd00::1]/", "http://100.64.0.1/",
            "http://0.0.0.0/", "https://example.com:8080/",
    })
    void refusesPrivateAddressesAndOddPorts(String url) {
        assertThatThrownBy(() -> strict.fetch(url)).isInstanceOfSatisfying(PageFetcher.Failure.class,
                f -> assertThat(f.code).isEqualTo("blocked"));
    }

    @Test
    void publicAddressesPass() throws Exception {
        assertThat(PageFetcher.isPublic(InetAddress.getByName("93.184.215.14"))).isTrue();
        assertThat(PageFetcher.isPublic(InetAddress.getByName("2606:2800:220:1::"))).isTrue();
    }

    // ---------------------------------------------------------------- against a local server

    HttpServer server;
    String base;
    /** Lets the test server through, but still refuses one "private" address to test redirect checks. */
    final PageFetcher local = new PageFetcher(a -> !a.getHostAddress().equals("10.0.0.1"), true);

    @BeforeEach
    void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        base = "http://127.0.0.1:" + server.getAddress().getPort();
        server.createContext("/article", ex -> reply(ex, 200, "text/html; charset=utf-8", "<h1>Zion</h1>".getBytes(StandardCharsets.UTF_8)));
        server.createContext("/latin1", ex -> reply(ex, 200, "text/html", "<meta charset=\"iso-8859-1\"><p>café</p>".getBytes(StandardCharsets.ISO_8859_1)));
        server.createContext("/moved", ex -> redirect(ex, "/article"));
        server.createContext("/loop", ex -> redirect(ex, "/loop"));
        server.createContext("/sneaky", ex -> redirect(ex, "http://10.0.0.1/"));
        server.createContext("/pdf", ex -> reply(ex, 200, "application/pdf", new byte[] {'%', 'P', 'D', 'F'}));
        server.createContext("/huge", ex -> reply(ex, 200, "text/html", new byte[PageFetcher.MAX_BYTES + 1]));
        server.createContext("/gone", ex -> reply(ex, 404, "text/html", "nope".getBytes(StandardCharsets.UTF_8)));
        server.start();
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    @Test
    void fetchesAPage() throws Exception {
        PageFetcher.Page page = local.fetch(base + "/article");
        assertThat(page.html()).isEqualTo("<h1>Zion</h1>");
        assertThat(page.url()).isEqualTo(base + "/article");
    }

    @Test
    void followsRedirectsAndReportsWhereItLanded() throws Exception {
        assertThat(local.fetch(base + "/moved").url()).isEqualTo(base + "/article");
    }

    @Test
    void givesUpOnRedirectLoops() {
        assertFails(base + "/loop", "unreachable");
    }

    @Test
    void checksEveryRedirectHop() {
        assertFails(base + "/sneaky", "blocked");
    }

    @Test
    void onlyReturnsHtml() {
        assertFails(base + "/pdf", "not-html");
    }

    @Test
    void capsTheBody() {
        assertFails(base + "/huge", "too-large");
    }

    @Test
    void reportsErrorPages() {
        assertFails(base + "/gone", "unreachable");
    }

    @Test
    void readsTheMetaCharsetWhenTheHeaderHasNone() throws Exception {
        assertThat(local.fetch(base + "/latin1").html()).contains("café");
    }

    private void assertFails(String url, String code) {
        assertThatThrownBy(() -> local.fetch(url)).isInstanceOfSatisfying(PageFetcher.Failure.class,
                f -> assertThat(f.code).isEqualTo(code));
    }

    private static void redirect(com.sun.net.httpserver.HttpExchange ex, String to) throws IOException {
        ex.getResponseHeaders().add("Location", to);
        ex.sendResponseHeaders(302, -1);
        ex.close();
    }

    private static void reply(com.sun.net.httpserver.HttpExchange ex, int status, String type, byte[] body) throws IOException {
        ex.getResponseHeaders().add("Content-Type", type);
        ex.sendResponseHeaders(status, body.length);
        try (OutputStream out = ex.getResponseBody()) {
            out.write(body);
        }
    }
}
