// Manual local chat uses Continuity's live memory check, never OpenCode's cloud catalogue.
const { localChoices } = require('../media/continuity-text');
const PROFILE = 'local-ollama';
const HARNESS = 'opencode-serve';

function catalog(snapshot) {
  const choices = localChoices(snapshot);
  const models = [];
  for (const entry of choices.models) {
    if (!entry.installed) continue;
    const { badge } = entry;
    const model = {
      id: 'ollama/' + entry.tag, label: entry.tag,
      aliases: (entry.context_tags || []).map(tag => 'ollama/' + tag),
      resolved: [badge.badge, badge.mark].filter(Boolean).join(' · '),
      disabled: !badge.usable || !choices.running || !entry.tools,
      why: choices.running ? badge.detail : choices.ollama,
    };
    models.push(model);
  }
  return { local: true, models, checked: JSON.stringify(models) };
}

// Show the choice even before a first local task creates the private profile.
function accounts(available, snapshot, selected) {
  const profile = available.find(a => a.id === PROFILE);
  const modelCatalog = catalog(snapshot);
  if (!profile && !modelCatalog.models.length && selected !== PROFILE) return available;
  const other = available.filter(a => a.id !== PROFILE);
  const local = {
    ...profile, id: PROFILE, name: 'Local models', label: 'Local models', short: 'Local',
    harness: HARNESS, harnesses: [HARNESS], signedIn: true, modelCatalog,
  };
  return [...other, local];
}

function requireModel(account, id) {
  const model = account.modelCatalog?.models.find(m => m.id === id);
  if (!model) throw new Error('Choose an installed local model.');
  if (account.unusable || model.disabled) throw new Error(account.unusable || model.why);
  return id;
}

module.exports = { PROFILE, HARNESS, catalog, accounts, requireModel };
