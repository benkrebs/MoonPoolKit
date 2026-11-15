import Testing
@testable import {{MODULE}}

struct AppInfoTests {
    @Test func nameIsSet() {
        #expect(AppInfo.name == "{{NAME}}")
    }
}
