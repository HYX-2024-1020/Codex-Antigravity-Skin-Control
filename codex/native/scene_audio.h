#pragma once
#include <mmdeviceapi.h>
#include <audiopolicy.h>

namespace cgss {
// A pop-out can create its own audio session after the engine's mute command.
// Only touch playback processes from this engine installation.
struct SceneAudioEvents : winrt::implements<SceneAudioEvents, IAudioSessionNotification, IMMNotificationClient> {
    const std::wstring root;
    std::atomic<bool> devicesChanged{true};
    explicit SceneAudioEvents(std::wstring directory) : root(std::move(directory)) {}

    HRESULT STDMETHODCALLTYPE OnSessionCreated(IAudioSessionControl* session) noexcept override {
        winrt::com_ptr<IAudioSessionControl2> control;
        DWORD pid = 0;
        if (FAILED(session->QueryInterface(IID_PPV_ARGS(control.put()))) ||
            control->GetProcessId(&pid) != S_OK || !pid) return S_OK;
        HANDLE process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
        if (!process) return S_OK;
        wchar_t path[32768];
        DWORD length = ARRAYSIZE(path);
        bool found = QueryFullProcessImageNameW(process, 0, path, &length);
        CloseHandle(process);
        if (!found || length <= root.size() || _wcsnicmp(path, root.c_str(), root.size())) return S_OK;
        auto name = wcsrchr(path, L'\\') + 1;
        for (auto player : {L"wallpaper32.exe", L"wallpaper64.exe", L"webwallpaper32.exe",
                            L"webwallpaper64.exe", L"edgewallpaper32.exe", L"edgewallpaper64.exe"}) {
            if (_wcsicmp(name, player)) continue;
            winrt::com_ptr<ISimpleAudioVolume> volume;
            if (SUCCEEDED(session->QueryInterface(IID_PPV_ARGS(volume.put()))))
                volume->SetMute(TRUE, nullptr);
            break;
        }
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE OnDeviceStateChanged(LPCWSTR, DWORD) noexcept override { devicesChanged = true; return S_OK; }
    HRESULT STDMETHODCALLTYPE OnDeviceAdded(LPCWSTR) noexcept override { devicesChanged = true; return S_OK; }
    HRESULT STDMETHODCALLTYPE OnDeviceRemoved(LPCWSTR) noexcept override { devicesChanged = true; return S_OK; }
    HRESULT STDMETHODCALLTYPE OnDefaultDeviceChanged(EDataFlow, ERole, LPCWSTR) noexcept override { return S_OK; }
    HRESULT STDMETHODCALLTYPE OnPropertyValueChanged(LPCWSTR, const PROPERTYKEY) noexcept override { return S_OK; }
};

class SceneAudio {
    winrt::com_ptr<SceneAudioEvents> events;
    winrt::com_ptr<IMMDeviceEnumerator> devices;
    std::vector<winrt::com_ptr<IAudioSessionManager2>> managers;
    void Unsubscribe() {
        for (auto& manager : managers) manager->UnregisterSessionNotification(events.get());
        managers.clear();
    }
public:
    explicit SceneAudio(std::wstring const& root) : events(winrt::make_self<SceneAudioEvents>(root)) {
        devices = winrt::create_instance<IMMDeviceEnumerator>(__uuidof(MMDeviceEnumerator));
        devices->RegisterEndpointNotificationCallback(events.get());
    }
    ~SceneAudio() {
        devices->UnregisterEndpointNotificationCallback(events.get());
        Unsubscribe();
    }
    void Refresh() {
        if (!events->devicesChanged.exchange(false)) return;
        winrt::com_ptr<IMMDeviceCollection> outputs;
        UINT count = 0;
        if (FAILED(devices->EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, outputs.put())) ||
            FAILED(outputs->GetCount(&count))) { events->devicesChanged = true; return; }
        Unsubscribe();
        for (UINT i = 0; i < count; ++i) {
            winrt::com_ptr<IMMDevice> output;
            winrt::com_ptr<IAudioSessionManager2> manager;
            if (FAILED(outputs->Item(i, output.put())) ||
                FAILED(output->Activate(__uuidof(IAudioSessionManager2), CLSCTX_ALL, nullptr, manager.put_void()))) continue;
            // Subscribe before taking the snapshot. GetCount enables delivery of new sessions.
            if (SUCCEEDED(manager->RegisterSessionNotification(events.get()))) managers.push_back(manager);
            winrt::com_ptr<IAudioSessionEnumerator> sessions;
            int total = 0;
            if (FAILED(manager->GetSessionEnumerator(sessions.put())) || FAILED(sessions->GetCount(&total))) continue;
            for (int j = 0; j < total; ++j) {
                winrt::com_ptr<IAudioSessionControl> session;
                if (SUCCEEDED(sessions->GetSession(j, session.put()))) events->OnSessionCreated(session.get());
            }
        }
    }
};
}
