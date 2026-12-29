import AVFoundation
import SwiftUI
import UniformTypeIdentifiers

struct Failure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

/// Calls to Rust, their JSON answer opened.
enum Rust {
    static func value(_ raw: UnsafeMutablePointer<CChar>?) throws -> Any {
        guard let raw else { throw Failure(message: "No answer from Rust") }
        defer { proto_free(raw) }
        let data = Data(String(cString: raw).utf8)
        let answer = try JSONSerialization.jsonObject(with: data) as? [String: Any] ?? [:]
        if let error = answer["error"] as? String { throw Failure(message: error) }
        return answer["ok"] ?? NSNull()
    }
}

/// A folder chosen by the user: what is needed to open it again at next launch.
struct SavedFolder: Codable, Identifiable {
    var path: String
    var bookmark: Data
    var id: String { path }
}

@MainActor
final class Library: ObservableObject {
    @Published var folders: [SavedFolder] = []
    @Published var files: [String: [String]] = [:]
    @Published var log: [String] = []
    @Published var busy = false
    /// Folders whose access is open: kept so for as long as the app runs.
    private var opened: [URL] = []

    func say(_ line: String) {
        log.insert(line, at: 0)
        print(line)
    }

    func start() {
        do {
            #if os(iOS)
            try AVAudioSession.sharedInstance().setCategory(.playback)
            try AVAudioSession.sharedInstance().setActive(true)
            #endif
            let support = try FileManager.default.url(
                for: .applicationSupportDirectory, in: .userDomainMask,
                appropriateFor: nil, create: true)
            _ = try Rust.value(proto_init(support.appendingPathComponent("proto.db").path))
        } catch {
            say("❌ Launch: \(error.localizedDescription)")
        }
        guard let data = UserDefaults.standard.data(forKey: "folders"),
            let saved = try? JSONDecoder().decode([SavedFolder].self, from: data)
        else {
            say("First launch: no folder saved")
            return
        }
        folders = saved.map(restore)
        save()
    }

    /// Opens a saved folder again. One that cannot be (its disk unplugged) is
    /// kept as it was, for the next launch.
    private func restore(_ saved: SavedFolder) -> SavedFolder {
        do {
            var stale = false
            let url = try URL(resolvingBookmarkData: saved.bookmark, bookmarkDataIsStale: &stale)
            let access = url.startAccessingSecurityScopedResource()
            if access { opened.append(url) }
            let found = try Rust.value(proto_restore(saved.path, url.path)) as? [String: Any]
            let path = found?["folder"] as? String ?? saved.path
            let moved = found?["moved"] as? Bool ?? false
            say("✅ Found again: \(path) (access \(access), stale \(stale), path changed \(moved))")
            let bookmark = stale ? try url.bookmarkData() : saved.bookmark
            list(path)
            return SavedFolder(path: path, bookmark: bookmark)
        } catch {
            say("❌ Not found again: \(saved.path): \(error.localizedDescription)")
            return saved
        }
    }

    func add(_ url: URL) async {
        busy = true
        defer { busy = false }
        let access = url.startAccessingSecurityScopedResource()
        if access { opened.append(url) }
        do {
            let bookmark = try url.bookmarkData()
            let began = Date()
            let path = url.path
            let (folder, samples, unreadable) = try await Task.detached {
                let scan = try Rust.value(proto_scan(path)) as? [String: Any] ?? [:]
                return (
                    scan["folder"] as? String ?? path,
                    scan["samples"] as? Int ?? 0,
                    scan["unreadable"] as? Int ?? 0
                )
            }.value
            let time = String(format: "%.1f", Date().timeIntervalSince(began))
            say("✅ Scanned: \(folder): \(samples) samples, \(unreadable) unreadable, \(time) s")
            folders.removeAll { $0.path == folder }
            folders.append(SavedFolder(path: folder, bookmark: bookmark))
            save()
            list(folder)
        } catch {
            say("❌ Scan (access \(access)): \(error.localizedDescription)")
        }
    }

    func play(_ file: String) {
        do {
            _ = try Rust.value(proto_play(file))
        } catch {
            say("❌ Play: \(error.localizedDescription)")
        }
    }

    private func list(_ folder: String) {
        do {
            files[folder] = try Rust.value(proto_files(folder)) as? [String] ?? []
        } catch {
            say("❌ List: \(error.localizedDescription)")
        }
    }

    private func save() {
        UserDefaults.standard.set(try? JSONEncoder().encode(folders), forKey: "folders")
    }
}

struct ContentView: View {
    @StateObject private var library = Library()
    @State private var choosing = false

    var body: some View {
        NavigationStack {
            List {
                Section("Log") {
                    ForEach(Array(library.log.enumerated()), id: \.offset) { _, line in
                        Text(line).font(.footnote).textSelection(.enabled)
                    }
                }
                ForEach(library.folders) { folder in
                    Section(folder.path) {
                        ForEach(library.files[folder.path] ?? [], id: \.self) { file in
                            Button((file as NSString).lastPathComponent) { library.play(file) }
                        }
                    }
                }
            }
            .navigationTitle("samplz prototype")
            .toolbar {
                if library.busy { ProgressView() }
                Button("Stop") { proto_stop() }
                Button("Add folder") { choosing = true }.disabled(library.busy)
            }
            .fileImporter(isPresented: $choosing, allowedContentTypes: [.folder]) { result in
                switch result {
                case .success(let url): Task { await library.add(url) }
                case .failure(let error): library.say("❌ Picker: \(error.localizedDescription)")
                }
            }
        }
        .onAppear { library.start() }
    }
}

@main
struct SamplzProtoApp: App {
    var body: some Scene {
        WindowGroup { ContentView() }
    }
}
