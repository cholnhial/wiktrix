package dev.chol.wiktrix;

import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

import java.util.Arrays;

import static org.assertj.core.api.Assertions.assertThat;

class ChannelTest {

    private final JsonMapper json = JsonMapper.builder().build();

    /** A recentchange event. */
    private JsonNode change(String wiki, String type, boolean bot, String comment) {
        return json.readTree("""
                {"wiki":"%s","type":"%s","bot":%s,"comment":"%s","title":"Zion"}
                """.formatted(wiki, type, bot, comment));
    }

    /** A topic-prediction event for an article edit. */
    private JsonNode article(String wiki, String kind, String editor, String... topics) {
        String predictions = String.join(",", Arrays.stream(topics).map(t -> "\"" + t + "\"").toList());
        return json.readTree("""
                {"wiki_id":"%s","page_change_kind":"%s",
                 "revision":{"rev_id":2,"rev_size":120,"editor":%s},
                 "prior_state":{"revision":{"rev_id":1,"rev_size":100}},
                 "predicted_classification":{"predictions":[%s]}}
                """.formatted(wiki, kind, editor, predictions));
    }

    private static final String VETERAN = "{\"edit_count\":5000,\"is_temp\":false,\"is_bot\":false}";

    @Test
    void allLetsThroughOnlyEditsToTheWiki() {
        assertThat(Channel.ALL.accepts(change("enwiki", "edit", true, ""), "enwiki")).isTrue();
        assertThat(Channel.ALL.accepts(change("dewiki", "edit", false, ""), "enwiki")).isFalse();
        for (String type : new String[] {"new", "log", "categorize"}) {
            assertThat(Channel.ALL.accepts(change("enwiki", type, false, ""), "enwiki")).as(type).isFalse();
        }
    }

    @Test
    void articleChannelsNeedAnEditWithARevisionBefore() {
        assertThat(Channel.SPORTS.accepts(article("enwiki", "edit", VETERAN, "Culture.Sports"), "enwiki")).isTrue();
        assertThat(Channel.SPORTS.accepts(article("dewiki", "edit", VETERAN, "Culture.Sports"), "enwiki")).isFalse();
        assertThat(Channel.SPORTS.accepts(article("enwiki", "create", VETERAN, "Culture.Sports"), "enwiki")).isFalse();

        JsonNode noPrior = json.readTree("""
                {"wiki_id":"enwiki","page_change_kind":"edit","revision":{"rev_id":2,"rev_size":120},
                 "predicted_classification":{"predictions":["Culture.Sports"]}}
                """);
        assertThat(Channel.SPORTS.accepts(noPrior, "enwiki")).isFalse();
    }

    @Test
    void topicsMatchByPrefix() {
        JsonNode space = article("enwiki", "edit", VETERAN, "STEM.Space", "STEM.STEM*");
        assertThat(Channel.SCIENCE.accepts(space, "enwiki")).isTrue();
        assertThat(Channel.SPACE.accepts(space, "enwiki")).isTrue();
        assertThat(Channel.SPORTS.accepts(space, "enwiki")).isFalse();

        JsonNode lagos = article("enwiki", "edit", VETERAN, "Geography.Regions.Africa.Western_Africa");
        assertThat(Channel.AFRICA.accepts(lagos, "enwiki")).isTrue();
        assertThat(Channel.EUROPE.accepts(lagos, "enwiki")).isFalse();

        assertThat(Channel.SCREEN.accepts(article("enwiki", "edit", VETERAN, "Culture.Media.Television"), "enwiki")).isTrue();
        assertThat(Channel.PEOPLE.accepts(article("enwiki", "edit", VETERAN, "Culture.Biography.Biography*"), "enwiki")).isTrue();
        assertThat(Channel.SPORTS.accepts(article("enwiki", "edit", VETERAN), "enwiki")).isFalse();
    }

    @Test
    void revertsAreFoundByTheirSummary() {
        for (String comment : new String[] {
                "Undid revision [[Special:Diff/1389231210|1389231210]] by Smith",
                "Reverted edits by Smith (talk) to last version by Jones",
                "Reverting possible vandalism by Smith to version by Jones. Report False Positive? Thanks, ClueBot NG.",
                "Restored revision 1234 by Jones",
                "rv vandalism",
                "rvv"}) {
            assertThat(Channel.REVERTS.accepts(change("enwiki", "edit", false, comment), "enwiki")).as(comment).isTrue();
        }
        assertThat(Channel.REVERTS.accepts(change("enwiki", "edit", false, "/* Early life */ copyedit"), "enwiki")).isFalse();
        assertThat(Channel.REVERTS.accepts(change("enwiki", "edit", false, "added sources about the river"), "enwiki")).isFalse();
    }

    @Test
    void newcomersAreTemporaryAccountsOrFreshEditors() {
        assertThat(Channel.NEWCOMERS.accepts(article("enwiki", "edit", "{\"edit_count\":3,\"is_temp\":true}"), "enwiki")).isTrue();
        assertThat(Channel.NEWCOMERS.accepts(article("enwiki", "edit", "{\"edit_count\":12,\"is_temp\":false}"), "enwiki")).isTrue();
        assertThat(Channel.NEWCOMERS.accepts(article("enwiki", "edit", VETERAN), "enwiki")).isFalse();
    }

    @Test
    void humansOnlyLeavesOutBots() {
        assertThat(Channel.HUMANS.accepts(change("enwiki", "edit", false, ""), "enwiki")).isTrue();
        assertThat(Channel.HUMANS.accepts(change("enwiki", "edit", true, ""), "enwiki")).isFalse();
    }

    @Test
    void idsAreLowercaseAndFindTheirChannel() {
        for (Channel channel : Channel.values()) {
            assertThat(channel.id()).matches("[a-z]+");
            assertThat(Channel.byId(channel.id())).contains(channel);
        }
        assertThat(Channel.byId("SPORTS")).isEmpty();
        assertThat(Channel.byId("nope")).isEmpty();
    }
}
