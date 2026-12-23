import Foundation

/// Lock-protected, `Sendable` container for a single `Task` that cancels automatically on replace
/// or deallocation — avoiding `@MainActor` `deinit` isolation errors under Swift strict concurrency.
internal final class CancellableTaskBox: @unchecked Sendable {
    private let lock = NSLock()
    private var task: Task<Void, Never>?

    init() {}

    deinit {
        cancel()
    }

    func replace(with newTask: Task<Void, Never>?) {
        lock.lock()
        let previous = task
        task = newTask
        lock.unlock()
        previous?.cancel()
    }

    func cancel() {
        replace(with: nil)
    }
}

/// Lock-protected, `Sendable` container for `NotificationCenter` observer tokens that automatically
/// unregisters all observers on `removeAll()` or deallocation.
internal final class NotificationObserverBag: @unchecked Sendable {
    private let lock = NSLock()
    private let center: NotificationCenter
    private var tokens: [NSObjectProtocol] = []

    init(center: NotificationCenter = .default) {
        self.center = center
    }

    deinit {
        removeAll()
    }

    func add(_ token: NSObjectProtocol) {
        lock.lock()
        tokens.append(token)
        lock.unlock()
    }

    func removeAll() {
        lock.lock()
        let current = tokens
        tokens = []
        lock.unlock()
        for token in current {
            center.removeObserver(token)
        }
    }
}
