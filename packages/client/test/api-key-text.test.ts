import { describe, expect, test } from "bun:test";
import { findSecret, looksLikeApiKey, withoutApiKeys, withoutSecret } from "../src/lib/api-key-text";
import { isReservedKeyName, VAULT_KEY_NAME } from "../src/lib/vault";

// Made-up keys with the real shapes (random runs with digits), never real ones. The non-AI ones and Google's are
// joined at run time: secret scanners read a literal of those shapes as a real key.
const ANTHROPIC = "sk-ant-api03-Zq8xW2pL5mN7vR1tY4uI9oP3aS6dF0gH-jK2lZ8xC5vB1nM4qW7eR9tY2uI6oP0aS3dF";
const OPENAI = "sk-proj-4fG7hJ2kL9mN1pQ5rS8tU3vW6xY0zA2bC4dE7fG9hJ1kL3mN5pQ";
const LEGACY = "sk-9aB3cD5eF7gH1iJ3kL5mN7oP9qR1sT3uV5wX7yZ9aB1cD3eF";
const DEEPSEEK = "sk-0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f";
const GOOGLE = ["AIza", "SyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q"].join("");
const OPENROUTER = ["sk", "or", "v1", "0123456789abcdef".repeat(4)].join("-");
const GITHUB = ["ghp", "Fake0Fake1Fake2Fake3Fake4Fake5Fake6F"].join("_");
const GITHUB_PAT = ["github", "pat", "11FAKE0000fake1111fake2", "x".repeat(59)].join("_");
const SLACK = ["xoxb", "000000000000", "0000000000000", "FakeFakeFakeFake"].join("-");
const STRIPE = ["sk", "live", "Fake0fake1fake2fake3fake4"].join("_");
const STRIPE_RK = ["rk", "live", "Fake0fake1fake2fake3fake4"].join("_");
const AWS = ["AKIA", "FAKE0FAKE1FAKE2F"].join("");
const OTHERS: [string, string][] = [
  [["glpat", "Fake0Fake1Fake2Fake3"].join("-"), "GITLAB_TOKEN"],
  [["npm", "Fake0Fake1Fake2Fake3Fake4Fake5Fake6F"].join("_"), "NPM_TOKEN"],
  [["hf", "Fake0Fake1Fake2Fake3Fake4Fake5Fake"].join("_"), "HF_TOKEN"],
  [["SG", "Fake0Fake1Fake2Fake3Fa", "Fake0Fake1Fake2Fake3Fake4Fake5Fake6Fake7Fak"].join("."), "SENDGRID_API_KEY"],
  [["shpat", "fa0e".repeat(8)].join("_"), "SHOPIFY_ACCESS_TOKEN"],
  [["1234567890", `AA${"Fake0".repeat(6)}Fak`].join(":"), "TELEGRAM_BOT_TOKEN"],
  ["postgres://reader:fake-pass-0000@db.acme.test:5432/app?sslmode=require", "DATABASE_URL"],
  ["mongodb+srv://app:fake-pass-0000@cluster0.acme.test/shop", "DATABASE_URL"],
];

describe("looksLikeApiKey", () => {
  test("finds the AI shapes people paste, with the Vault name each gets", () => {
    expect(looksLikeApiKey(`minha chave é ${ANTHROPIC}`)).toEqual({
      key: ANTHROPIC,
      ai: true,
      name: "MY_ANTHROPIC_API_KEY",
    });
    expect(looksLikeApiKey(OPENAI)).toEqual({ key: OPENAI, ai: true, name: "MY_OPENAI_API_KEY" });
    expect(looksLikeApiKey(`usa essa: ${LEGACY}.`)).toEqual({ key: LEGACY, ai: true, name: "MY_OPENAI_API_KEY" });
    expect(looksLikeApiKey(`deepseek ${DEEPSEEK}\nvaleu`)).toEqual({ key: DEEPSEEK, ai: true, name: "" });
    expect(looksLikeApiKey(`https://x.dev/?key=${GOOGLE}`)).toEqual({
      key: GOOGLE,
      ai: true,
      name: "MY_GEMINI_API_KEY",
    });
    expect(looksLikeApiKey(`\`${ANTHROPIC}\``)?.key).toBe(ANTHROPIC);
    expect(looksLikeApiKey(`tenho créditos na openrouter: ${OPENROUTER}`)).toEqual({
      key: OPENROUTER,
      ai: true,
      name: "OPENROUTER_API_KEY",
    });
  });

  test("finds other services' secrets as not an AI key", () => {
    expect(looksLikeApiKey(`o token: ${GITHUB}`)).toEqual({ key: GITHUB, ai: false, name: "GITHUB_TOKEN" });
    expect(looksLikeApiKey(GITHUB_PAT)).toEqual({ key: GITHUB_PAT, ai: false, name: "GITHUB_TOKEN" });
    expect(looksLikeApiKey(`slack ${SLACK}`)).toEqual({ key: SLACK, ai: false, name: "SLACK_TOKEN" });
    expect(looksLikeApiKey(STRIPE)).toEqual({ key: STRIPE, ai: false, name: "STRIPE_SECRET_KEY" });
    expect(looksLikeApiKey(STRIPE_RK)).toEqual({ key: STRIPE_RK, ai: false, name: "STRIPE_RESTRICTED_KEY" });
    expect(looksLikeApiKey(`aws ${AWS}`)).toEqual({ key: AWS, ai: false, name: "AWS_ACCESS_KEY_ID" });
    for (const [key, name] of OTHERS) {
      expect(looksLikeApiKey(`usa (${key}).`)).toEqual({ key, ai: false, name });
      expect(withoutApiKeys(`usa ${key}, por favor`, "•••")).toBe("usa •••, por favor");
    }
  });

  test("every name it offers is one the Vault takes", () => {
    for (const key of [
      ANTHROPIC,
      OPENAI,
      LEGACY,
      GOOGLE,
      OPENROUTER,
      GITHUB,
      SLACK,
      STRIPE,
      STRIPE_RK,
      AWS,
      ...OTHERS.map(([k]) => k),
    ]) {
      const name = looksLikeApiKey(key)?.name ?? "";
      expect(VAULT_KEY_NAME.test(name)).toBe(true);
      expect(isReservedKeyName(name)).toBe(false);
    }
  });

  test("normal text with sk- words, prefixes alone and hyphenated names is not a key", () => {
    for (const text of [
      "o sk-learn resolve isso",
      "as chaves de API do Claude começam com sk-ant-",
      "a branch sk-this-is-a-very-long-branch-name está pronta",
      "task-1234567890123456789012 no Linear",
      "sk-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "AIza curto: AIzaSyA1b2C3",
      "bom dia, @ada",
      "tokens do GitHub começam com ghp_ ou github_pat_",
      "o canal xoxo-pessoal",
      "sk_live_ é a chave de produção do Stripe",
      "AKIAAAAAAAAAAAAAAAAA",
      "my_ghp_variable_name_is_long_enough_here",
      "roda npm_config_registry e npm_lifecycle_event_with_a_long_name",
      "o arquivo SG.relatorio.final e o hf_hub_download",
      "postgres://user:password@db.acme.test/app",
      "postgres://postgres:postgres123@localhost:5432/dev",
      "postgres://reader:fake-pass-0000@db.example.com/app",
      "postgres://reader:<sua-senha-123>@db.acme.test/app",
      ["postgres://reader:$", "{DB_PASSWORD_1}@db.acme.test/app"].join(""),
      "postgres://db.acme.test:5432/app",
      "https://ada:fake-pass-0000@docs.acme.test/guia",
      "a reunião é 1234567890:AA de tarde",
    ]) {
      expect(looksLikeApiKey(text)).toBeNull();
    }
  });
});

describe("withoutApiKeys", () => {
  test("takes the keys out and keeps the rest of the message", () => {
    expect(withoutApiKeys(`minha chave é ${ANTHROPIC} e a outra ${GOOGLE}, conecta?`)).toBe(
      "minha chave é e a outra , conecta?",
    );
    expect(withoutApiKeys(`${OPENAI}\n@ada usa essa`)).toBe("@ada usa essa");
    expect(withoutApiKeys("o sk-learn fica")).toBe("o sk-learn fica");
    expect(withoutApiKeys(`@ada guarda ${GITHUB} e ${STRIPE}`)).toBe("@ada guarda e");
  });

  test("with a mark, each key is put as the mark and nothing else changes", () => {
    expect(withoutApiKeys(`guarda essa ${OPENAI} pra mim`, "•••")).toBe("guarda essa ••• pra mim");
    expect(withoutApiKeys("o sk-learn fica", "•••")).toBe("o sk-learn fica");
  });
});

describe("findSecret", () => {
  test("a password written as text, in Markdown and in the app's languages, is found whole", () => {
    for (const [text, key] of [
      ["2. Sign in as ada@example.com, password: blue-kite-42", "blue-kite-42"],
      ["The password: blue-kite-42.", "blue-kite-42"],
      ["(password: blue-kite-42)", "blue-kite-42"],
      ["{password: blue-kite-42}", "blue-kite-42"],
      ["Passwords: blue-kite-42", "blue-kite-42"],
      ["**Password:** blue-kite-42", "blue-kite-42"],
      ["**Password**: **blue-kite-42**", "blue-kite-42"],
      ["**password: blue-kite-42**", "blue-kite-42"],
      ["Password: *blue-kite-42*", "blue-kite-42"],
      ["Password: `blue-kite-42`", "blue-kite-42"],
      ["password: 'blue kite 42'", "blue kite 42"],
      ["| password | blue-kite-42 |", "blue-kite-42"],
      ["|**Password**|`blue-kite-42`|", "blue-kite-42"],
      ["Password：\nblue-kite-42", "blue-kite-42"],
      ["**Password:**\nblue-kite-42\nThen go on.", "blue-kite-42"],
      ['{"password":"blue-kite-42","user":"ada"}', "blue-kite-42"],
      ["DB_PASSWORD=blue$kite42!", "blue$kite42!"],
      ["password: 90817263", "90817263"],
      ["token: Bearer blue-kite-42", "blue-kite-42"],
      ["password: sunshine", "sunshine"],
      ["password: ADMINPASS", "ADMINPASS"],
      ["password: $ecretPa55", "$ecretPa55"],
      ["password: P@ss(word)1", "P@ss(word)1"],
      ["password: Kite42x;Zq9!", "Kite42x;Zq9!"],
      ["password: Kite42x,Zq9!, then go on", "Kite42x,Zq9!"],
      ["password: blue,kite42", "blue,kite42"],
      ["senha: pipaAzul'42", "pipaAzul'42"],
      ['password: "it"s-blue-42"', 'it"s-blue-42'],
      ["senha: pipa-azul-42", "pipa-azul-42"],
      ["Passwort: blauer-drache", "blauer-drache"],
      ["Mot de passe : cerf-volant-42", "cerf-volant-42"],
      ["contraseña: cometa-azul", "cometa-azul"],
      ["Пароль: змей-42-синий", "змей-42-синий"],
      ["管理员密码：blue-kite-42，然后登录", "blue-kite-42"],
      ["パスワード:blue-kite-42です", "blue-kite-42"],
    ] as const) {
      const found = findSecret(text);
      expect(found).toEqual({ key, ai: false, name: "" });
      if (found) expect(withoutSecret(text, found)).not.toContain(key);
    }
  });

  test("a placeholder, a variable, code, a link or plain words is no password", () => {
    for (const text of [
      "password: <your password>",
      "password: YOUR_PASSWORD",
      "password: PASSWORD",
      "API_KEY=$API_KEY",
      "password: $dbPassword",
      "set PASSWORD=%DB_PASSWORD%",
      ["token: $", "{TOKEN}"].join(""),
      "token = get_token()",
      'token = getenv("TOKEN")',
      'token = getenv("TOKEN", "none")',
      'token = data["token"].strip();',
      "token: `gh auth token`",
      "token: {{token}}",
      "password: ********",
      "password: DB_PASSWORD",
      "api key: https://docs.acme.test/keys",
      "Password:\n\nAsk the administrator.",
      "Password:\nOverview",
      "| User | Password | Workspace |\n| --- | --- | --- |",
      '{"password":"","user":"ada-lovelace"}',
      "パスワード：管理者に確認してください",
      "Never write a password here, ask for it.",
      "the tokens: hundreds of them",
    ])
      expect([text, findSecret(text)]).toEqual([text, null]);
  });

  test("a key of a known shape comes first, with its Vault name", () => {
    expect(findSecret(`password: blue-kite-42, token: ${GITHUB}`)).toEqual({
      key: GITHUB,
      ai: false,
      name: "GITHUB_TOKEN",
    });
  });

  test("one the saved text already has is passed over, a new one beside it isn't", () => {
    const saved = `password: blue-kite-42\ntoken: ${GITHUB}`;
    expect(findSecret(`${saved}\nMore steps.`, { saved })).toBeNull();
    expect(findSecret(`${saved}\npassword: red-kite-77`, { saved })?.key).toBe("red-kite-77");
    // The word after a saved one isn't a value of its own.
    expect(findSecret(`${saved}\nAlso: password:blue-kite-42 together`, { saved })).toBeNull();
  });

  test("a new password that is only part of the saved words is asked about", () => {
    for (const [saved, key] of [
      ["Sign in at https://bluekite.example.com", "bluekite"],
      ["Say welcome.", "welcome"],
      ["password: blue-kite-42", "blue-kite-4"],
    ] as const)
      expect(findSecret(`${saved}\npassword: ${key}`, { saved })?.key).toBe(key);
  });

  test("one kept as written is passed over, not the next", () => {
    const text = "token: refresh\npassword: blue-kite-42";
    expect(findSecret(text)?.key).toBe("refresh");
    expect(findSecret(text, { kept: ["refresh"] })?.key).toBe("blue-kite-42");
    expect(findSecret(text, { kept: ["refresh", "blue-kite-42"] })).toBeNull();
  });

  test("a password told to the model is found in what it wrote, named or not", () => {
    const told = "Sign in with **Password:** blue-kite-42";
    expect(findSecret("Sign in; the password is blue-kite-42.", { told })?.key).toBe("blue-kite-42");
    expect(findSecret("Sign in with the Vault's password.", { told })).toBeNull();
  });
});

describe("withoutSecret", () => {
  const removed = (text: string) => {
    const found = findSecret(text);
    if (!found) throw new Error(`not found: ${text}`);
    return withoutSecret(text, found);
  };

  test("takes it out everywhere and leaves the rest as it was", () => {
    expect(removed("1. Open it\n   - password: blue-kite-42 before anything\n   - again, blue-kite-42  \n")).toBe(
      "1. Open it\n   - password:  before anything\n   - again,   \n",
    );
  });

  test("out of a link too, with no space put in it", () => {
    expect(removed("password: kite42blue\nhttps://ada:kite42blue@db.test")).toBe("password: \nhttps://ada:@db.test");
  });

  test("never out of a longer word", () => {
    expect(removed("Password: request it.\nOpen a pull request, list the requests by request-id.")).toBe(
      "Password:  it.\nOpen a pull , list the requests by request-id.",
    );
  });

  test("nothing around it is asked about next", () => {
    for (const value of ["kite42blue", '"kite42blue"', "'kite42blue'", "`kite42blue`", "**kite42blue**"])
      for (const name of [
        "password:",
        "password: ",
        "DB_PASSWORD=",
        "**Password:**",
        "**Password:** ",
        "token: Bearer ",
        "密码：",
      ])
        for (const after of [
          " before continuing",
          " ./deploy.sh",
          "\nstep2next",
          "\nContinue",
          ", before",
          "** before",
        ])
          expect([name + value + after, findSecret(removed(name + value + after))]).toEqual([
            name + value + after,
            null,
          ]);
    expect(findSecret(removed("Password:\nkite42blue\nstep2next"))).toBeNull();
    expect(findSecret(removed("|password|kite42blue|step2next|"))).toBeNull();
    expect(findSecret(removed('{"password":"kite42blue","user":"ada-lovelace"}'))).toBeNull();
  });
});
