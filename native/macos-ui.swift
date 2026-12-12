import AppKit
import ApplicationServices
import Foundation

struct Request: Decodable {
    let action: String
    let pid: Int32?
    let target: Target?
    let text: String?
}

struct Target: Codable, Equatable {
    let path: [Int]
    let role: String
    let subrole: String
    let label: String
    let identifier: String
    let parents: [String]
}

enum ControlError: Error {
    case message(String)
}

func value(_ element: AXUIElement, _ attribute: String) -> CFTypeRef? {
    var result: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, attribute as CFString, &result) == .success ? result : nil
}

func string(_ element: AXUIElement, _ attribute: String, limit: Int = 250) -> String {
    if let text = value(element, attribute) as? String { return String(text.prefix(limit)) }
    if let number = value(element, attribute) as? NSNumber { return number.stringValue }
    return ""
}

func element(_ source: AXUIElement, _ attribute: String) -> AXUIElement? {
    guard let raw = value(source, attribute), CFGetTypeID(raw) == AXUIElementGetTypeID() else { return nil }
    return (raw as! AXUIElement)
}

func children(_ source: AXUIElement) -> [AXUIElement] {
    value(source, kAXChildrenAttribute) as? [AXUIElement] ?? []
}

func target(_ source: AXUIElement, _ path: [Int], _ parents: [String]) -> Target {
    let title = string(source, kAXTitleAttribute)
    return Target(
        path: path,
        role: string(source, kAXRoleAttribute),
        subrole: string(source, kAXSubroleAttribute),
        label: title.isEmpty ? string(source, kAXDescriptionAttribute) : title,
        identifier: string(source, kAXIdentifierAttribute),
        parents: parents
    )
}

func signature(_ target: Target) -> String {
    [target.role, target.subrole, target.identifier, target.label].joined(separator: "\u{1f}")
}

func secure(_ target: Target) -> Bool {
    target.subrole == kAXSecureTextFieldSubrole || target.role == "AXSecureTextField"
}

func actions(_ source: AXUIElement, _ target: Target) -> [String] {
    guard !secure(target), (value(source, kAXEnabledAttribute) as? NSNumber)?.boolValue != false else { return [] }
    var list: CFArray?
    AXUIElementCopyActionNames(source, &list)
    let supported = list as? [String] ?? []
    var result: [String] = []
    if supported.contains(kAXPressAction) { result.append("press") }
    if supported.contains(kAXShowMenuAction) { result.append("show_menu") }
    var settable = DarwinBoolean(false)
    if [kAXTextFieldRole, kAXTextAreaRole, kAXComboBoxRole].contains(target.role),
       AXUIElementIsAttributeSettable(source, kAXValueAttribute as CFString, &settable) == .success,
       settable.boolValue {
        result.append("set_text")
    }
    return result
}

// The root indices distinguish visible application windows from its own menu bar.
func roots(_ app: AXUIElement) -> [AXUIElement] {
    let windows = value(app, kAXWindowsAttribute) as? [AXUIElement] ?? []
    var visible = windows.filter { (value($0, kAXMinimizedAttribute) as? NSNumber)?.boolValue != true }
    if visible.isEmpty {
        if let window = element(app, kAXFocusedWindowAttribute) ?? element(app, kAXMainWindowAttribute) {
            visible = [window]
        } else {
            visible = children(app).filter { string($0, kAXRoleAttribute) == kAXWindowRole }
        }
    }
    return visible + (element(app, kAXMenuBarAttribute).map { [$0] } ?? [])
}

func snapshot(_ app: AXUIElement) -> [[String: Any]] {
    var output: [[String: Any]] = []
    var visited = 0
    let deadline = Date().addingTimeInterval(5)
    func walk(_ source: AXUIElement, _ path: [Int], _ parents: [String]) {
        guard path.count <= 12, visited < 520, output.count < 140, Date() < deadline else { return }
        visited += 1
        let item = target(source, path, parents)
        if secure(item) { return }
        let available = actions(source, item)
        let text = string(source, kAXValueAttribute, limit: 600)
        if !item.label.isEmpty || !available.isEmpty || !text.isEmpty ||
            [kAXWindowRole, kAXMenuBarRole, kAXTextAreaRole].contains(item.role) {
            output.append(["target": item, "actions": available, "value": text])
        }
        let ancestry = parents + [signature(item)]
        for (index, child) in children(source).prefix(120).enumerated() {
            walk(child, path + [index], ancestry)
        }
    }
    for (index, root) in roots(app).prefix(20).enumerated() { walk(root, [index], []) }
    return output
}

func locate(_ app: AXUIElement, _ expected: Target) throws -> AXUIElement {
    var branch = roots(app)
    var parents: [String] = []
    for (depth, index) in expected.path.enumerated() {
        guard branch.indices.contains(index) else { break }
        let source = branch[index]
        let current = target(source, Array(expected.path.prefix(depth + 1)), parents)
        if secure(current) { break }
        if depth + 1 == expected.path.count, current == expected { return source }
        parents.append(signature(current))
        branch = children(source)
    }
    throw ControlError.message("Интерфейс приложения изменился. Сделайте новый mac_snapshot.")
}

func run(_ request: Request) throws -> [String: Any] {
    let applications = NSWorkspace.shared.runningApplications.filter {
        $0.activationPolicy == .regular && !$0.isTerminated && $0.bundleIdentifier != nil
    }
    if request.action == "list" {
        return ["accessibility": AXIsProcessTrusted(), "apps": applications.map {
            ["pid": $0.processIdentifier, "name": $0.localizedName ?? "", "bundleId": $0.bundleIdentifier ?? ""]
        }]
    }
    guard AXIsProcessTrusted() else {
        throw ControlError.message("Разрешите Schai в настройках macOS → Конфиденциальность и безопасность → Универсальный доступ.")
    }
    guard let pid = request.pid, let application = applications.first(where: { $0.processIdentifier == pid }) else {
        throw ControlError.message("Приложение закрыто. Вызовите mac_apps заново.")
    }
    let app = AXUIElementCreateApplication(application.processIdentifier)
    AXUIElementSetMessagingTimeout(app, 0.6)
    if request.action == "snapshot" {
        return ["app": application.localizedName ?? "", "nodes": snapshot(app)]
    }
    guard let expected = request.target else { throw ControlError.message("Нужен ref из mac_snapshot.") }
    let source = try locate(app, expected)
    guard actions(source, expected).contains(request.action) else {
        throw ControlError.message("Этот элемент не поддерживает указанное действие.")
    }
    let code: AXError
    switch request.action {
    case "press":
        code = AXUIElementPerformAction(source, kAXPressAction as CFString)
    case "show_menu":
        code = AXUIElementPerformAction(source, kAXShowMenuAction as CFString)
    case "set_text":
        guard let text = request.text, text.utf16.count <= 20_000 else {
            throw ControlError.message("Укажите текст длиной до 20 000 символов.")
        }
        code = AXUIElementSetAttributeValue(source, kAXValueAttribute as CFString, text as CFString)
    default:
        throw ControlError.message("Неизвестное действие.")
    }
    guard code == .success else {
        throw ControlError.message("Приложение не подтвердило действие (AX \(code.rawValue)). Проверьте mac_snapshot.")
    }
    return ["ok": true, "app": application.localizedName ?? "", "role": expected.role, "label": expected.label]
}

do {
    let request = try JSONDecoder().decode(Request.self, from: FileHandle.standardInput.readDataToEndOfFile())
    var result = try run(request)
    if let nodes = result["nodes"] as? [[String: Any]] {
        result["nodes"] = try nodes.map { raw -> [String: Any] in
            var node = raw
            if let target = node["target"] as? Target {
                node["target"] = try JSONSerialization.jsonObject(with: JSONEncoder().encode(target))
            }
            return node
        }
    }
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: result))
} catch ControlError.message(let message) {
    FileHandle.standardOutput.write((try? JSONSerialization.data(withJSONObject: ["error": message])) ?? Data())
} catch {
    FileHandle.standardOutput.write(Data("{\"error\":\"Не удалось выполнить команду управления macOS.\"}".utf8))
}
