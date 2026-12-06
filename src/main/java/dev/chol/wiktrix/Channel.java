package dev.chol.wiktrix;

import tools.jackson.databind.JsonNode;

import java.util.Arrays;
import java.util.List;
import java.util.Optional;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.regex.Pattern;

/**
 * What the rain is tuned to. Only article edits ever pass (no talk, user or category pages); ALL is every one of them. Topics and regions come from the
 * machine-learning model Wikimedia runs on every article edit; signals pick edits by who made
 * them or why.
 */
enum Channel {

    ALL("ALL EDITS", Group.ALL, Feed.RECENT, event -> true),

    SCIENCE("SCIENCE & TECH", Group.TOPICS, Feed.ARTICLES, topics("STEM.")),
    SPACE("SPACE", Group.TOPICS, Feed.ARTICLES, topics("STEM.Space")),
    HEALTH("HEALTH", Group.TOPICS, Feed.ARTICLES, topics("STEM.Medicine_&_Health")),
    COMPUTING("COMPUTING", Group.TOPICS, Feed.ARTICLES, topics("STEM.Computing", "STEM.Technology", "Culture.Media.Software")),
    POLITICS("POLITICS", Group.TOPICS, Feed.ARTICLES, topics("History_and_Society.Politics_and_government")),
    WAR("WAR & CONFLICT", Group.TOPICS, Feed.ARTICLES, topics("History_and_Society.Military_and_warfare")),
    HISTORY("HISTORY", Group.TOPICS, Feed.ARTICLES, topics("History_and_Society.History")),
    BUSINESS("BUSINESS", Group.TOPICS, Feed.ARTICLES, topics("History_and_Society.Business_and_economics")),
    PEOPLE("PEOPLE", Group.TOPICS, Feed.ARTICLES, topics("Culture.Biography.")),
    SPORTS("SPORTS", Group.TOPICS, Feed.ARTICLES, topics("Culture.Sports")),
    MUSIC("MUSIC", Group.TOPICS, Feed.ARTICLES, topics("Culture.Media.Music")),
    SCREEN("FILM & TV", Group.TOPICS, Feed.ARTICLES, topics("Culture.Media.Films", "Culture.Media.Television")),
    GAMES("VIDEO GAMES", Group.TOPICS, Feed.ARTICLES, topics("Culture.Media.Video_games")),
    RELIGION("RELIGION & PHILOSOPHY", Group.TOPICS, Feed.ARTICLES, topics("Culture.Philosophy_and_religion")),

    AFRICA("AFRICA", Group.REGIONS, Feed.ARTICLES, topics("Geography.Regions.Africa.")),
    AMERICAS("AMERICAS", Group.REGIONS, Feed.ARTICLES, topics("Geography.Regions.Americas.")),
    ASIA("ASIA", Group.REGIONS, Feed.ARTICLES, topics("Geography.Regions.Asia.")),
    EUROPE("EUROPE", Group.REGIONS, Feed.ARTICLES, topics("Geography.Regions.Europe.")),
    OCEANIA("OCEANIA", Group.REGIONS, Feed.ARTICLES, topics("Geography.Regions.Oceania")),

    REVERTS("REVERTS", Group.SIGNALS, Feed.RECENT, Channel::isRevert),
    NEWCOMERS("NEWCOMERS", Group.SIGNALS, Feed.ARTICLES, Channel::isNewcomer),
    HUMANS("HUMANS ONLY", Group.SIGNALS, Feed.RECENT, event -> !event.path("bot").asBoolean(false));

    enum Group { ALL, TOPICS, REGIONS, SIGNALS }

    /** The two Wikimedia streams the channels read. Both are public; neither needs a key. */
    enum Feed {

        /** Every change on every wiki. Only article edits pass: they have a before and after to show, and they're the pages people read. */
        RECENT("/recentchange", Edit::from) {
            @Override
            boolean isEdit(JsonNode event, String wiki) {
                return wiki.equals(event.path("wiki").asString(""))
                        && "edit".equals(event.path("type").asString(""))
                        && event.path("namespace").asInt(-1) == ARTICLE_NAMESPACE;
            }
        },

        /** One event per article edit, labelled with the topics the model sees in the article. Only article edits pass, as above. */
        ARTICLES("/mediawiki.page_outlink_topic_prediction_change.v1", Edit::fromPrediction) {
            @Override
            boolean isEdit(JsonNode event, String wiki) {
                return wiki.equals(event.path("wiki_id").asString(""))
                        && "edit".equals(event.path("page_change_kind").asString(""))
                        && event.path("page").path("namespace_id").asInt(-1) == ARTICLE_NAMESPACE
                        && event.path("prior_state").path("revision").has("rev_size");
            }
        };

        /** MediaWiki's main namespace: the articles. Talk, User, Category and the rest are 1 and up. */
        private static final int ARTICLE_NAMESPACE = 0;

        private final String path;
        private final Function<JsonNode, Edit> reader;

        Feed(String path, Function<JsonNode, Edit> reader) {
            this.path = path;
            this.reader = reader;
        }

        String path() { return path; }

        Edit toEdit(JsonNode event) { return reader.apply(event); }

        abstract boolean isEdit(JsonNode event, String wiki);
    }

    /** What {@code /channels} sends the browser to build its menu. */
    record Info(String id, String label, String group) { }

    // "Undid revision 123 by …", "Reverted edits by … to last version by …", "Reverting possible vandalism by …" (ClueBot NG),
    // "Restored revision …", "rv vandalism", "rvv"
    private static final Pattern REVERT = Pattern.compile("(?i)\\b(undid revision|reverted|reverting|restored revision)\\b|^rvv?\\b");
    private static final int NEWCOMER_EDITS = 50;

    private final String label;
    private final Group group;
    private final Feed feed;
    private final Predicate<JsonNode> rule;

    Channel(String label, Group group, Feed feed, Predicate<JsonNode> rule) {
        this.label = label;
        this.group = group;
        this.feed = feed;
        this.rule = rule;
    }

    String id() { return name().toLowerCase(); }

    Feed feed() { return feed; }

    Info info() { return new Info(id(), label, group.name()); }

    boolean accepts(JsonNode event, String wiki) {
        return feed.isEdit(event, wiki) && rule.test(event);
    }

    static Optional<Channel> byId(String id) {
        return Arrays.stream(values()).filter(channel -> channel.id().equals(id)).findFirst();
    }

    static List<Info> infos() {
        return Arrays.stream(values()).map(Channel::info).toList();
    }

    /** Any of the model's predicted topics starts with one of {@code prefixes}. */
    private static Predicate<JsonNode> topics(String... prefixes) {
        return event -> {
            for (JsonNode topic : event.path("predicted_classification").path("predictions")) {
                String name = topic.asString("");
                for (String prefix : prefixes) {
                    if (name.startsWith(prefix)) return true;
                }
            }
            return false;
        };
    }

    private static boolean isRevert(JsonNode event) {
        return REVERT.matcher(event.path("comment").asString("")).find();
    }

    private static boolean isNewcomer(JsonNode event) {
        JsonNode editor = event.path("revision").path("editor");
        return editor.path("is_temp").asBoolean(false) || editor.path("edit_count").asInt(Integer.MAX_VALUE) < NEWCOMER_EDITS;
    }
}
