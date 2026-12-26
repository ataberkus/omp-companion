import SwiftUI
import BackgroundTasks
import UserNotifications
import OMPCompanionKit

@main
struct OMPCompanionApp: App {
    @UIApplicationDelegateAdaptor(OMPAppDelegate.self) private var appDelegate
    @Environment(\.scenePhase) private var scenePhase
    private var store: AppStore { appDelegate.store }

    var body: some Scene {
        WindowGroup {
            RootContainerView(store: store)
                .preferredColorScheme(store.themePreference.colorScheme)
                .task { await store.bootstrap() }
                .onOpenURL { url in
                    store.handleIncomingURL(url)
                }
                .onChange(of: scenePhase) { _, phase in
                    Task {
                        await store.handleScenePhaseChange(phase)
                    }
                    if phase == .background {
                        OMPAppDelegate.scheduleBackgroundRefresh()
                    }
                }
        }
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("New Session") {
                    store.presentQuickStart()
                }
                .keyboardShortcut("n", modifiers: .command)
            }
            CommandMenu("Companion") {
                Button("Command Palette") {
                    store.isQuickSwitcherPresented.toggle()
                }
                .keyboardShortcut("k", modifiers: .command)

                Button("Switch Host") {
                    store.isHostSwitcherPresented = true
                }
                .keyboardShortcut("h", modifiers: [.command, .shift])

                Button("Force Sync Now") {
                    Task { await store.forceSync() }
                }
                .keyboardShortcut("r", modifiers: .command)

                Divider()

                Button("Stop Active Turn") {
                    Task { await store.abortActiveSession() }
                }
                .keyboardShortcut(".", modifiers: .command)
                .disabled(store.selectedSession?.isWorking != true)
            }
        }
    }
}

final class OMPAppDelegate: NSObject, UIApplicationDelegate {
    static let refreshTaskId = "dev.omp.companion.refresh"
    let store = AppStore()

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        // Install before returning from launch. A cold notification tap can precede the first SwiftUI task.
        store.notificationManager.onAuthorized = { application.registerForRemoteNotifications() }
        store.notificationManager.installDelegate()
        store.confirmBudget = { message in
            // Present over the active sheet too, including New Session and Resume from History.
            guard let scene = application.connectedScenes.compactMap({ $0 as? UIWindowScene })
                .first(where: { $0.activationState == .foregroundActive }),
                  var presenter = scene.keyWindow?.rootViewController else { return false }
            while let next = presenter.presentedViewController { presenter = next }
            guard !(presenter is UIAlertController), !presenter.isBeingDismissed,
                  presenter.viewIfLoaded?.window != nil else { return false }
            return await withCheckedContinuation { answer in
                let alert = UIAlertController(title: "Spending limit reached", message: message, preferredStyle: .alert)
                alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in answer.resume(returning: false) })
                alert.addAction(UIAlertAction(title: "Send once", style: .destructive) { _ in answer.resume(returning: true) })
                presenter.present(alert, animated: true)
            }
        }
        BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.refreshTaskId, using: nil) { [weak self] task in
            guard let refreshTask = task as? BGAppRefreshTask else {
                task.setTaskCompleted(success: false)
                return
            }
            self?.handleBackgroundRefresh(refreshTask)
        }
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        store.didRegisterForRemoteNotifications(deviceToken: deviceToken)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        store.didFailToRegisterForRemoteNotifications(error)
    }

    static func scheduleBackgroundRefresh() {
        let request = BGAppRefreshTaskRequest(identifier: refreshTaskId)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
        try? BGTaskScheduler.shared.submit(request)
    }

    private func handleBackgroundRefresh(_ task: BGAppRefreshTask) {
        Self.scheduleBackgroundRefresh()
        let work = Task { @MainActor in
            let ok = await self.store.performBackgroundAttentionCheck()
            task.setTaskCompleted(success: ok)
        }
        task.expirationHandler = {
            work.cancel()
        }
    }
}
