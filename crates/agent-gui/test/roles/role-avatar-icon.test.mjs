// Role avatar icons (K-brain role_avatar_icons): the icon name is read, checked, compared and
// written with the avatar; it is left out of writes to a backend without the capability; the
// Gateway snapshot says whether the backend stores icons. The picker has no text field for the
// glyph: with the capability it offers searchable icons (a bounded page at a time) above the
// emoji, without it only the emoji. RoleAvatar shows the icon and falls back to the glyph.
// The icon set is mocked: a known name loads a component that renders a marked <svg>, any
// other name loads nothing and the fallback shows.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const roles = loader.loadModule("@liveagent/ui/lib/settings/roles.ts");
const sync = loader.loadModule("@liveagent/ui/lib/settings/sync.ts");
const settings = loader.loadModule("src/lib/settings/index.ts");

const shared = (relative) =>
  fileURLToPath(new URL(`../../../agent-ui/src/${relative}`, import.meta.url));

const wireRole = (avatar) => ({
  id: "r1",
  name: "Reviewer",
  description: "",
  prompt: "p",
  enabled: true,
  ...(avatar ? { avatar } : {}),
});

test("an icon avatar round-trips between the wire and the settings shape", () => {
  roles.forgetRoleWireOriginals();
  const avatar = { glyph: "R", color: "blue", icon: "magnifying-glass" };
  const [role] = roles.rolesFromWire([wireRole(avatar)]);
  assert.deepEqual(role.avatar, avatar);
  assert.deepEqual(roles.rolesToWire([role], { avatarIcons: true })[0].avatar, avatar);
  // A backend that sent the icon stores icons: an unchanged avatar goes back as it came.
  assert.deepEqual(roles.rolesToWire([role])[0].avatar, avatar);
  // Changing the icon writes the new one to a backend with the capability.
  const changed = { ...role, avatar: { ...avatar, icon: "shield" } };
  assert.deepEqual(roles.rolesToWire([changed], { avatarIcons: true })[0].avatar, {
    glyph: "R",
    color: "blue",
    icon: "shield",
  });
  assert.deepEqual(settings.normalizeSettings({ roles: [role], rolesRevision: 1 }).roles, [role]);
  roles.forgetRoleWireOriginals();
});

test("without role_avatar_icons a new icon is left out of the write", () => {
  roles.forgetRoleWireOriginals();
  const [role] = roles.rolesFromWire([wireRole({ glyph: "🧐", color: "teal" })]);
  const picked = { ...role, avatar: { glyph: "R", color: "teal", icon: "shield" } };
  assert.deepEqual(roles.rolesToWire([picked])[0].avatar, { glyph: "R", color: "teal" });
  assert.deepEqual(roles.rolesToWire([picked], { avatarIcons: false })[0].avatar, {
    glyph: "R",
    color: "teal",
  });
  // A role created here (no original) goes the same way.
  const fresh = { ...picked, id: "fresh" };
  assert.deepEqual(roles.rolesToWire([fresh])[0].avatar, { glyph: "R", color: "teal" });
  assert.deepEqual(roles.rolesToWire([fresh], { avatarIcons: true })[0].avatar, fresh.avatar);
  roles.forgetRoleWireOriginals();
});

test("invalid icon names read as none and fail the form's check", () => {
  const invalid = ["Search", "-search", "search-", "search--glass", "search glass", "", 7];
  for (const icon of [...invalid, "a".repeat(65)]) {
    const [role] = roles.rolesFromWire([wireRole({ glyph: "R", color: "blue", icon })]);
    assert.deepEqual(role.avatar, { glyph: "R", color: "blue" }, String(icon));
    assert.equal(roles.isRoleAvatarIcon(icon), false, String(icon));
    assert.equal(
      roles.roleFieldProblem({
        name: "Reviewer",
        description: "",
        prompt: "",
        avatar: { glyph: "R", color: "blue", icon },
      }),
      "icon",
      String(icon),
    );
  }
  assert.equal(roles.isRoleAvatarIcon("a".repeat(64)), true);
  assert.equal(
    roles.roleFieldProblem({
      name: "Reviewer",
      description: "",
      prompt: "",
      avatar: { glyph: "R", color: "blue", icon: "a11y-check" },
    }),
    null,
  );
  roles.forgetRoleWireOriginals();
});

test("a session's role carries its icon, and a changed icon is a changed role", () => {
  const role = roles.readSessionRole({
    id: "r1",
    name: "Reviewer",
    avatar: { glyph: "R", color: "blue", icon: "shield" },
  });
  assert.deepEqual(role.avatar, { glyph: "R", color: "blue", icon: "shield" });
  const bad = roles.readSessionRole({
    id: "r1",
    name: "Reviewer",
    avatar: { glyph: "R", color: "blue", icon: "Not Valid" },
  });
  assert.deepEqual(bad.avatar, { glyph: "R", color: "blue" });
  assert.equal(roles.sameSessionRole(role, { ...role, avatar: { ...role.avatar } }), true);
  assert.equal(roles.sameSessionRole(role, bad), false);
});

test("the icon glyph is the name's initial, or ? without a name", () => {
  assert.equal(roles.roleIconGlyph("reviewer"), "R");
  assert.equal(roles.roleIconGlyph(" 审查官 "), "审");
  assert.equal(roles.roleIconGlyph(""), "?");
});

test("roleAvatarIcons rides the Gateway snapshot and decides whether icons are sent", () => {
  roles.forgetRoleWireOriginals();
  const role = { ...wireRole({ glyph: "R", color: "blue", icon: "shield" }), id: "icon-role" };
  const on = settings.normalizeSettings({
    roles: [role],
    rolesRevision: 3,
    roleAvatarIcons: true,
  });
  assert.equal(on.roleAvatarIcons, true);
  const onPayload = sync.buildGatewaySettingsSyncPayload(on);
  assert.equal(onPayload.roleAvatarIcons, true);
  assert.equal(onPayload.roles[0].avatar.icon, "shield");
  const off = settings.normalizeSettings({ roles: [role], rolesRevision: 3 });
  const offPayload = sync.buildGatewaySettingsSyncPayload(off);
  assert.equal(offPayload.roleAvatarIcons, false);
  assert.deepEqual(offPayload.roles[0].avatar, { glyph: "R", color: "blue" });
  // No revision (no roles): no icons either.
  assert.equal("roleAvatarIcons" in settings.normalizeSettings({ roleAvatarIcons: true }), false);
  const web = sync.applyGatewaySettingsSyncPayload(settings.normalizeSettings({}), {
    rolesRevision: 3,
    roleAvatarIcons: true,
  });
  assert.equal(web.roleAvatarIcons, true);
  // A WebUI edit does not carry the flag: the receiver keeps its own value.
  assert.equal(
    sync.applyGatewaySettingsSyncPayload(on, { roles: [], rolesRevision: 3 }).roleAvatarIcons,
    true,
  );
  assert.equal("roleAvatarIcons" in sync.redactSettingsForWebStorage(on), false);
  roles.forgetRoleWireOriginals();
});

// ---- DOM: RoleAvatar and RoleAvatarPicker with the icon library mocked ----

const KNOWN = new Set(["shield", "magnifying-glass"]);

function iconEntries(count) {
  const entries = [
    { name: "shield", category: "security", tags: ["protect", "guard"] },
    { name: "magnifying-glass", category: "interface", tags: ["search", "find"] },
  ];
  for (let index = 0; entries.length < count; index += 1) {
    entries.push({ name: `filler-${index}`, category: "shapes", tags: [] });
  }
  return entries;
}

async function withDom(task, { icons = iconEntries(2) } = {}) {
  const ref = {};
  const h = (...args) => ref.React.createElement(...args);
  const env = await createDomTestEnv({
    mocks: {
      [shared("components/IconSet.tsx")]: new Proxy({}, { get: () => () => null }),
      // A native select, so the category can be set without the popup.
      [shared("components/ui/select.tsx")]: {
        Select: ({ value, onValueChange, children }) =>
          h(
            "select",
            {
              "data-select": "",
              value,
              onChange: (event) => onValueChange(event.currentTarget.value),
            },
            children,
          ),
        SelectTrigger: () => null,
        SelectValue: () => null,
        SelectContent: ({ children }) => children,
        SelectItem: ({ value, children }) => h("option", { value }, children),
      },
      [shared("components/roles/roleIconSet.ts")]: {
        ROLE_ICONS: icons,
        loadRoleIcon: async (name) =>
          KNOWN.has(name) || name.startsWith("filler-")
            ? ({ size }) => h("svg", { "data-icon": name, width: size })
            : null,
      },
      "kubai-icons/categories.json": {
        __esModule: true,
        default: [
          { id: "interface", en: "Interface" },
          { id: "security", en: "Security" },
          { id: "shapes", en: "Shapes" },
          { id: "weather", en: "Weather" },
        ],
      },
    },
  });
  ref.React = env.React;
  const host = document.body.appendChild(document.createElement("div"));
  const root = env.createRoot(host);
  const render = (type, props) =>
    env.act(async () => root.render(env.React.createElement(type, props)));
  // Lets lazy modules resolve and Suspense show them.
  const settle = async () => {
    for (let round = 0; round < 5; round += 1) {
      await env.act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    }
  };
  try {
    await task({ env, host, render, settle });
  } finally {
    await env.act(async () => root.unmount());
    host.remove();
    env.cleanup();
  }
}

test("RoleAvatar shows the icon, and the glyph while loading or for an unknown name", async () => {
  await withDom(async ({ env, host, render, settle }) => {
    const { RoleAvatar } = env.loadModule("@liveagent/ui/components/roles/RoleAvatar.tsx");
    await render(RoleAvatar, {
      name: "Reviewer",
      avatar: { glyph: "R", color: "blue", icon: "shield" },
      size: "lg",
    });
    const avatar = host.querySelector("[data-role-avatar]");
    assert.equal(avatar.getAttribute("role"), "img");
    assert.equal(avatar.getAttribute("aria-label"), "Reviewer");
    assert.equal(avatar.getAttribute("data-role-avatar"), "blue");
    await settle();
    const svg = avatar.querySelector("svg[data-icon='shield']");
    assert.ok(svg, avatar.innerHTML);
    assert.equal(svg.getAttribute("width"), "26");
    assert.equal(avatar.textContent, "");

    await render(RoleAvatar, {
      name: "Reviewer",
      avatar: { glyph: "R", color: "blue", icon: "no-such-icon" },
    });
    await settle();
    assert.equal(host.querySelector("svg"), null);
    assert.equal(host.querySelector("[data-role-avatar]").textContent, "R");

    await render(RoleAvatar, { name: "Reviewer", avatar: { glyph: "🧐", color: "teal" } });
    assert.equal(host.querySelector("[data-role-avatar]").textContent, "🧐");
  });
});

function setInput(input, value) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  setter.call(input, value);
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
}

// jsdom's selector engine does not match an astral emoji in an attribute value, so the emoji
// buttons are found by reading the attribute.
function emojiButton(host, glyph) {
  return [...host.querySelectorAll("button")].find(
    (button) => button.getAttribute("aria-label") === glyph,
  );
}

test("without the capability the picker offers emoji and colors, no text field", async () => {
  await withDom(async ({ env, host, render, settle }) => {
    const { RoleAvatarPicker } = env.loadModule(
      "@liveagent/ui/components/roles/RoleAvatarPicker.tsx",
    );
    const changes = [];
    await render(RoleAvatarPicker, {
      name: "Reviewer",
      value: { glyph: "🧐", color: "teal" },
      onChange: (value) => changes.push(value),
    });
    await settle();
    assert.equal(host.querySelector("input"), null);
    assert.equal(host.querySelector("[data-role-avatar-icons]"), null);
    const emoji = emojiButton(host, "🔍");
    await env.act(async () => emoji.click());
    assert.deepEqual(changes.at(-1), { glyph: "🔍", color: "teal" });
    assert.equal(emojiButton(host, "🧐").getAttribute("aria-pressed"), "true");
  });
});

test("with the capability an icon sets glyph, color and icon; an emoji clears it", async () => {
  await withDom(async ({ env, host, render, settle }) => {
    const { RoleAvatarPicker } = env.loadModule(
      "@liveagent/ui/components/roles/RoleAvatarPicker.tsx",
    );
    const changes = [];
    const props = (value) => ({
      name: "reviewer",
      value,
      icons: true,
      onChange: (next) => changes.push(next),
    });
    await render(RoleAvatarPicker, props({ glyph: "🧐", color: "teal" }));
    await settle();
    // An emoji avatar opens on the emoji list; the switch shows one list at a time.
    assert.equal(host.querySelector("[data-role-avatar-icons]"), null);
    assert.equal(
      host.querySelector("[data-role-avatar-mode='emoji']").getAttribute("aria-pressed"),
      "true",
    );
    await env.act(async () => host.querySelector("[data-role-avatar-mode='icon']").click());
    await settle();
    assert.equal(emojiButton(host, "🧐"), undefined);
    // The only text field is the icon search.
    const inputs = [...host.querySelectorAll("input")];
    assert.equal(inputs.length, 1);
    assert.equal(inputs[0].type, "search");
    const option = host.querySelector("[data-role-avatar-icon-option='shield']");
    assert.equal(option.getAttribute("aria-label"), "shield");
    assert.equal(option.getAttribute("aria-pressed"), "false");
    await env.act(async () => option.click());
    assert.deepEqual(changes.at(-1), { glyph: "R", color: "teal", icon: "shield" });

    await render(RoleAvatarPicker, props(changes.at(-1)));
    await settle();
    assert.equal(
      host.querySelector("[data-role-avatar-icon-option='shield']").getAttribute("aria-pressed"),
      "true",
    );
    // The icon avatar marks no emoji as chosen.
    await env.act(async () => host.querySelector("[data-role-avatar-mode='emoji']").click());
    assert.equal(emojiButton(host, "🧐").getAttribute("aria-pressed"), "false");
    await env.act(async () => host.querySelector("[data-role-avatar-mode='icon']").click());
    await settle();
    // A color keeps the icon.
    const blue = host.querySelector("button[aria-label='蓝'], button[aria-label='Blue']");
    await env.act(async () => blue.click());
    assert.deepEqual(changes.at(-1), { glyph: "R", color: "blue", icon: "shield" });
    // An emoji clears it.
    await env.act(async () => host.querySelector("[data-role-avatar-mode='emoji']").click());
    await env.act(async () => emojiButton(host, "🔍").click());
    assert.deepEqual(changes.at(-1), { glyph: "🔍", color: "teal" });
  });
});

test("the icon search matches names and tags, filters by category and pages the grid", async () => {
  await withDom(
    async ({ env, host, render, settle }) => {
      const { RoleAvatarPicker } = env.loadModule(
        "@liveagent/ui/components/roles/RoleAvatarPicker.tsx",
      );
      await render(RoleAvatarPicker, { name: "R", icons: true, onChange: () => {} });
      await settle();
      const options = () =>
        [...host.querySelectorAll("[data-role-avatar-icon-option]")].map((button) =>
          button.getAttribute("data-role-avatar-icon-option"),
        );
      // 202 icons: a bounded page is mounted, and "show more" adds the next one.
      assert.equal(options().length, 96);
      const more = [...host.querySelectorAll("button")].find((button) =>
        /再显示一些|Show more/.test(button.textContent),
      );
      await env.act(async () => more.click());
      assert.equal(options().length, 192);

      const search = host.querySelector("input[type='search']");
      await env.act(async () => setInput(search, "find"));
      await settle();
      assert.deepEqual(options(), ["magnifying-glass"]);
      await env.act(async () => setInput(search, "SHIELD"));
      await settle();
      assert.deepEqual(options(), ["shield"]);
      await env.act(async () => setInput(search, "no match at all"));
      await settle();
      assert.deepEqual(options(), []);
      assert.match(host.textContent, /没有匹配的图标|No matching icons/);

      await env.act(async () => setInput(search, ""));
      const select = host.querySelector("select[data-select]");
      // Categories without line icons are not offered.
      assert.deepEqual(
        [...select.querySelectorAll("option")].map((item) => item.value),
        ["__all__", "interface", "security", "shapes"],
      );
      await env.act(async () => {
        select.value = "security";
        select.dispatchEvent(new window.Event("change", { bubbles: true }));
      });
      await settle();
      assert.deepEqual(options(), ["shield"]);
    },
    { icons: iconEntries(202) },
  );
});
