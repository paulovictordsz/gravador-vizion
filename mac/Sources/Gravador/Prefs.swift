import AVFoundation

/// Preferências salvas entre uma abertura e outra.
enum Prefs {
    private static var store: UserDefaults { .standard }

    static var cameraID: String? {
        get { store.string(forKey: "camera") }
        set { store.set(newValue, forKey: "camera") }
    }
    /// `nil` = padrão do sistema; vazio = sem microfone.
    static var microphoneID: String? {
        get { store.string(forKey: "microphone") }
        set { store.set(newValue, forKey: "microphone") }
    }
    /// O microfone que vale agora. Se o escolhido estiver desconectado, usa o do sistema
    /// sem apagar a escolha.
    static var defaultMicrophone: String? {
        let system = AVCaptureDevice.default(for: .audio)?.uniqueID
        guard let saved = microphoneID else { return system }
        if saved.isEmpty { return nil }
        return AVCaptureDevice(uniqueID: saved) == nil ? system : saved
    }
    static var background: Backdrop.Style? {
        get { store.string(forKey: "background").flatMap(Backdrop.Style.init) }
        set { store.set(newValue?.rawValue, forKey: "background") }
    }
    static var countdown: Bool {
        get { store.object(forKey: "countdown") as? Bool ?? true }
        set { store.set(newValue, forKey: "countdown") }
    }
    static var openBrowser: Bool {
        get { store.object(forKey: "openBrowser") as? Bool ?? true }
        set { store.set(newValue, forKey: "openBrowser") }
    }
}
