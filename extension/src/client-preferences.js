// Cross-client identifiers only. The daemon remains the sole store and account authority.
class ClientPreferences {
  constructor(client, model) { Object.assign(this, { client, model }); }
  get supported() { return !!this.model.state.client_preferences; }
  get manual() { return this.model.state.client_preferences?.manual; }
  get agentManual() { return this.model.state.client_preferences?.agent_manual; }
  async set(params) {
    const value = await this.client.request('client.preferences.set', params);
    this.model.state.client_preferences = value;
    this.model.all.client_preferences = value;
    this.model.emitter.fire();
    return value;
  }
  async choose(manual, confirmation) {
    if (!this.supported) return;
    const params = { manual };
    if (confirmation) params.confirm_pending_transfer = confirmation;
    await this.set(params);
  }
  async chooseAgent(agent_manual) { if (this.supported) await this.set({ agent_manual }); }
}
module.exports = { ClientPreferences };
