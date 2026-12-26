import SwiftUI

struct SpendingBudget: Codable, Hashable, Sendable {
    struct Period: Codable, Hashable, Sendable {
        let spent: Double
        let limit: Double
    }
    let day: Period
    let month: Period
    let warning: Bool
    let blocked: Bool
    let unknown: [String]
    let unavailable: Bool?
}

struct BudgetView: View {
    @Bindable var store: AppStore
    @State private var daily: Double = 0
    @State private var monthly: Double = 0
    @State private var current: SpendingBudget?
    @State private var failure: String?
    @State private var busy = false

    var body: some View {
        Form {
            if let budget = store.snapshot.budget ?? current {
                Section("Recorded spend") {
                    period("Today", budget.day)
                    period("This month", budget.month)
                    if budget.unavailable == true {
                        Label("Spend data is unavailable. Automatic tasks pause while limits are enabled.", systemImage: "exclamationmark.triangle").foregroundStyle(.red)
                    } else if budget.blocked {
                        Label("Limit reached. Automatic jobs are paused.", systemImage: "pause.circle").foregroundStyle(.red)
                    } else if budget.warning {
                        Label("At least 80% of a budget has been spent.", systemImage: "exclamationmark.triangle")
                            .foregroundStyle(.orange)
                    }
                    if !budget.unknown.isEmpty {
                        Text("Cost unavailable for \(budget.unknown.joined(separator: ", ")).")
                            .foregroundStyle(.secondary)
                    }
                }
            }
            if let failure { Text(verbatim: failure).foregroundStyle(.red) }
            if busy { ProgressView() }
            if current != nil {
                Section {
                    field("Daily", $daily)
                    field("Monthly", $monthly)
                    Button("Save limits") { Task { await refresh(save: true) } }
                        .disabled(!store.canPerformMutatingActions || busy || daily < 0 || monthly < 0)
                } header: {
                    Text("Limits in USD")
                } footer: {
                    Text("Set a limit to zero to disable it. Manual sends ask for confirmation after a limit is reached.")
                }
            }
        }
        .navigationTitle("Spending limits")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: store.activeHostID) { await refresh() }
        .refreshable { await refresh() }
    }

    private func period(_ title: String, _ period: SpendingBudget.Period) -> some View {
        let spent = period.spent.formatted(.currency(code: "USD"))
        let limit = period.limit.formatted(.currency(code: "USD"))
        return LabeledContent(title, value: period.limit > 0 ? "\(spent) / \(limit)" : spent)
    }

    private func field(_ title: String, _ value: Binding<Double>) -> some View {
        LabeledContent(title) {
            TextField(title, value: value, format: .number.grouping(.never))
                .keyboardType(.decimalPad).multilineTextAlignment(.trailing)
        }
    }

    @MainActor private func refresh(save: Bool = false) async {
        guard !busy, let client = store.activeClient else { return }
        busy = true
        defer { busy = false }
        do {
            if save {
                _ = try await client.postRaw("/api/budget", jsonObject: ["daily": daily, "monthly": monthly])
                await store.forceSync()
            }
            let response: SpendingBudget = try await client.get("/api/budget")
            guard client.host.id == store.activeHostID else { return }
            current = response
            daily = response.day.limit
            monthly = response.month.limit
            failure = nil
            if save { store.showToast("Spending limits saved.") }
        } catch { failure = error.localizedDescription }
    }
}
