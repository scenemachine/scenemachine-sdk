/**
 * SceneMachineNames.cpp: the nickname words (see SceneMachineNames.h).
 *
 * The lists are in alphabetical order, and their order is the meaning: the
 * word at place n stands for the byte n. So a word is never moved or
 * changed once boards are out there, or a board's nickname would change.
 */

#include "SceneMachineNames.h"

#include <string.h>

static const char *const ADJECTIVES[256] = {
  "ace", "agile", "alert", "ancient", "bold", "bouncy", "brave", "breezy",
  "bright", "brilliant", "brisk", "bubbly", "bumpy", "busy", "calm",
  "candid", "chatty", "cheeky", "cheerful", "cheery", "chill", "chunky",
  "clean", "clear", "clever", "cloudy", "clumsy", "cold", "comfy", "cool",
  "cosmic", "cozy", "crafty", "crazy", "creepy", "crisp", "cuddly",
  "curious", "curly", "cute", "dainty", "daring", "dark", "dashing", "deep",
  "dizzy", "dreamy", "dry", "dusty", "eager", "easy", "edgy", "epic",
  "exotic", "fabulous", "fair", "famous", "fancy", "fast", "fearless",
  "feisty", "fierce", "fiery", "fine", "flashy", "floppy", "fluffy", "foggy",
  "fond", "free", "fresh", "friendly", "frosty", "frozen", "fruity", "fun",
  "funky", "funny", "furry", "fussy", "fuzzy", "gentle", "giant", "giddy",
  "glad", "glossy", "glowing", "golden", "goofy", "grand", "great", "groovy",
  "grumpy", "hairy", "hale", "handy", "happy", "hardy", "hasty", "hearty",
  "heavy", "hefty", "hidden", "honest", "hopeful", "huge", "humble",
  "hungry", "icy", "jazzy", "jolly", "joyful", "jumbo", "keen", "kind",
  "leafy", "lean", "light", "lively", "lofty", "loose", "loud", "lovely",
  "loyal", "lucid", "lucky", "lush", "magic", "meek", "mega", "mellow",
  "merry", "mighty", "mild", "mini", "misty", "modest", "moody", "muddy",
  "mystic", "narrow", "neat", "nice", "nifty", "nimble", "noble", "noisy",
  "nutty", "odd", "patient", "peaceful", "perky", "playful", "plush",
  "polished", "polite", "posh", "pretty", "proud", "puffy", "pure", "quick",
  "quiet", "quirky", "radiant", "rainy", "rapid", "rare", "ready", "regal",
  "rich", "rocky", "rosy", "rough", "round", "rowdy", "royal", "rugged",
  "rustic", "safe", "salty", "sandy", "sassy", "savvy", "serene", "shaggy",
  "sharp", "shining", "shiny", "shy", "silent", "silky", "silly", "simple",
  "sleek", "sleepy", "slick", "slim", "slow", "sly", "smart", "smiley",
  "smooth", "snappy", "sneaky", "snowy", "snug", "soft", "solar", "solid",
  "sonic", "speedy", "spicy", "spooky", "sporty", "steady", "stellar",
  "stormy", "stout", "strong", "sturdy", "sunny", "super", "sweet", "swift",
  "tall", "tame", "tasty", "tender", "thirsty", "tidy", "tiny", "tough",
  "tricky", "trim", "trusty", "unique", "upbeat", "urban", "vast", "velvet",
  "vivid", "wacky", "warm", "wavy", "wee", "wicked", "wild", "windy", "wise",
  "witty", "wobbly", "wooden", "woolly", "worthy", "young",
};

static const char *const MODIFIERS[256] = {
  "alpine", "amber", "aqua", "arctic", "ash", "auburn", "aurora", "autumn",
  "azure", "bamboo", "bay", "bayou", "beach", "beige", "berry", "birch",
  "black", "blaze", "blue", "bluff", "bog", "brass", "breeze", "brick",
  "bronze", "brook", "brown", "butte", "butter", "canal", "canyon",
  "caramel", "castle", "cave", "cavern", "cedar", "chalk", "charcoal",
  "cherry", "chrome", "cinnamon", "citrus", "clay", "cliff", "cloud", "coal",
  "coast", "cobalt", "cocoa", "coffee", "comet", "copper", "coral", "cosmos",
  "cotton", "cove", "crater", "cream", "creek", "crimson", "crystal",
  "cyclone", "dale", "dawn", "daylight", "delta", "denim", "desert", "dew",
  "diamond", "disco", "dotted", "dune", "dusk", "ebony", "echo", "eclipse",
  "ember", "emerald", "fern", "fire", "flame", "fleece", "fog", "forest",
  "frost", "galaxy", "garden", "garnet", "ginger", "glacier", "glass",
  "glen", "glitter", "gold", "gorge", "granite", "grape", "gray", "green",
  "grotto", "grove", "gust", "hail", "harbor", "haze", "heath", "highland",
  "hill", "honey", "ice", "indigo", "inlet", "iris", "iron", "island",
  "isle", "ivory", "jade", "jazz", "jungle", "khaki", "lace", "lagoon",
  "lake", "lava", "leather", "lemon", "lilac", "lime", "linen", "lunar",
  "maple", "marble", "marina", "maroon", "marsh", "meadow", "mesa",
  "midnight", "mint", "mist", "mocha", "monsoon", "moon", "moor", "moss",
  "mountain", "mustard", "navy", "nebula", "neon", "nickel", "night", "noon",
  "nova", "oak", "oasis", "ocean", "olive", "onyx", "opal", "orange",
  "orchard", "orchid", "paisley", "pastel", "pasture", "peach", "peak",
  "pearl", "pine", "pink", "plaid", "platinum", "plum", "polar", "polka",
  "pond", "poppy", "prairie", "pumpkin", "purple", "quartz", "rain",
  "rainbow", "rapids", "ravine", "red", "reef", "ridge", "river", "rock",
  "rose", "ruby", "rust", "saffron", "sage", "sand", "satin", "scarlet",
  "sea", "shadow", "shore", "silk", "silver", "sky", "slate", "smoke",
  "snow", "spark", "spotty", "spring", "star", "steel", "stone", "storm",
  "stream", "striped", "suede", "summer", "summit", "sun", "sunrise",
  "sunset", "sunshine", "surf", "swamp", "tan", "teal", "thunder", "tide",
  "tin", "titanium", "tundra", "tweed", "twilight", "upland", "vale",
  "valley", "village", "vineyard", "violet", "volcano", "walnut", "wave",
  "white", "willow", "wind", "wine", "winter", "wood", "woods", "wool",
  "yellow", "zinc",
};

static const char *const NOUNS[256] = {
  "alien", "ant", "ape", "archer", "badger", "bandit", "bard", "baron",
  "bat", "beagle", "bear", "beast", "beaver", "bee", "beetle", "bird",
  "bison", "boa", "boar", "buffalo", "bug", "bull", "bunny", "butterfly",
  "calf", "camel", "canary", "captain", "cat", "centaur", "champ", "chef",
  "chick", "chicken", "chimp", "clam", "cleric", "cobra", "cod", "collie",
  "colt", "condor", "cop", "cougar", "cow", "cowboy", "coyote", "crab",
  "crane", "cricket", "croc", "crow", "cub", "cyborg", "cyclops", "deer",
  "dino", "dog", "dolphin", "donkey", "dove", "dragon", "drake", "druid",
  "drummer", "duck", "duke", "dwarf", "eagle", "eel", "elephant", "elf",
  "elk", "emu", "explorer", "fairy", "falcon", "fawn", "ferret", "finch",
  "fish", "flea", "fox", "frog", "gargoyle", "genie", "ghost", "ghoul",
  "giraffe", "gnome", "gnu", "goat", "goblin", "golem", "goose", "gorilla",
  "griffin", "grizzly", "gull", "hamster", "hare", "hawk", "hen", "hermit",
  "hero", "heron", "hippo", "hog", "hornet", "horse", "hound", "hunter",
  "husky", "hydra", "imp", "impala", "jaguar", "jester", "kitten", "kitty",
  "kiwi", "knight", "koala", "kraken", "lamb", "lark", "leopard", "lion",
  "lizard", "llama", "lobster", "lynx", "mage", "mammoth", "mare", "mermaid",
  "mink", "minotaur", "mole", "monk", "monkey", "monster", "moose", "moth",
  "mouse", "mule", "mustang", "newt", "ninja", "nomad", "nymph", "octopus",
  "ogre", "orc", "otter", "outlaw", "owl", "ox", "oyster", "paladin",
  "panda", "panther", "parrot", "pegasus", "penguin", "perch", "phoenix",
  "pig", "pigeon", "pilot", "pioneer", "piper", "pirate", "pixie", "pony",
  "poodle", "pug", "puma", "pup", "puppy", "python", "quail", "rabbit",
  "raccoon", "ram", "ranger", "rat", "raven", "rhino", "robin", "robot",
  "rogue", "ronin", "rooster", "rover", "sailor", "salmon", "samurai",
  "scout", "seal", "serpent", "shark", "sheep", "sheriff", "shrimp", "siren",
  "skunk", "sloth", "slug", "snail", "snake", "sorcerer", "sparrow",
  "specter", "sphinx", "spider", "spirit", "sprite", "spy", "squid",
  "squire", "squirrel", "stag", "swallow", "swan", "thief", "tiger", "titan",
  "toad", "troll", "trout", "tuna", "turkey", "turtle", "unicorn", "vampire",
  "viking", "viper", "voyager", "walrus", "warden", "warlock", "wasp",
  "weasel", "whale", "witch", "wizard", "wolf", "worm", "wraith", "wren",
  "wyvern", "yak", "yeti", "zebra", "zombie",
};

void sceneMachineNickname(const uint8_t mac[6], char *out) {
  const char *words[3] = {ADJECTIVES[mac[3]], MODIFIERS[mac[4]],
                          NOUNS[mac[5]]};
  size_t n = 0;
  for (int i = 0; i < 3; i++) {
    if (i > 0) out[n++] = '-';
    size_t len = strlen(words[i]);
    memcpy(out + n, words[i], len);
    n += len;
  }
  out[n] = 0;
}


const char *sceneMachineNicknameWord(uint8_t list, uint8_t index) {
  if (list == 0) return ADJECTIVES[index];
  if (list == 1) return MODIFIERS[index];
  return NOUNS[index];
}
