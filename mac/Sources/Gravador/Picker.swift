import ScreenCaptureKit

/// Seletor do macOS: passe o mouse sobre uma tela ou janela e escolha.
@MainActor
final class Picker: NSObject, SCContentSharingPickerObserver {
    private var done: ((CaptureSource?) -> Void)?

    func choose(_ done: @escaping (CaptureSource?) -> Void) {
        self.done = done
        let picker = SCContentSharingPicker.shared
        var configuration = SCContentSharingPickerConfiguration()
        configuration.allowedPickerModes = [.singleDisplay, .singleWindow]
        configuration.excludedBundleIDs = [Bundle.main.bundleIdentifier ?? "com.studiovizion.gravador"]
        picker.defaultConfiguration = configuration
        picker.maximumStreamCount = 1
        picker.add(self)
        picker.isActive = true
        picker.present()
    }

    private func finish(_ source: CaptureSource?) {
        let picker = SCContentSharingPicker.shared
        picker.remove(self)
        picker.isActive = false
        done?(source)
        done = nil
    }

    nonisolated func contentSharingPicker(_ picker: SCContentSharingPicker, didUpdateWith filter: SCContentFilter,
                                          for stream: SCStream?) {
        // Só o que foi escolhido interessa; a captura é montada pelo app, com a bolha.
        let source: CaptureSource? = switch filter.style {
        case .window: filter.includedWindows.first.map { .window($0.windowID) }
        case .display: filter.includedDisplays.first.map { .display($0.displayID) }
        default: nil
        }
        Task { @MainActor in self.finish(source) }
    }

    nonisolated func contentSharingPicker(_ picker: SCContentSharingPicker, didCancelFor stream: SCStream?) {
        Task { @MainActor in self.finish(nil) }
    }

    nonisolated func contentSharingPickerStartDidFailWithError(_ error: any Error) {
        Task { @MainActor in self.finish(nil) }
    }
}
