# 아이디어팩토리 믹싱 스튜디오 (IdeaFactory Mixing Studio) — Free Open-Source Edition v1.0.0

행사 MC, 레크리에이션 진행자, 파티 호스트, DJ를 위해 **아이디어팩토리(IDEA FACTORY)**가 무료로 배포하는 **PC(Windows Portable EXE) + 안드로이드(Standalone APK)** 올인원 DJ 믹싱 스튜디오입니다.

> **English Summary**: IdeaFactory Mixing Studio is a free, open-source dual-deck DJ mixing and live event MC workstation for Windows (Electron portable app) and Android (standalone native WebView + local HTTP/WebSocket studio server). It features real-time 3-band RGB waveforms, 4-channel Master + Headphone PFL monitoring, Web MIDI controller support (Hercules Universal DJ), 100% copyright-free procedural WebAudio sound effects, custom user MP3 pads, and built-in event MC modes.

---

## 주요 기능 (Key Features)

| 영역 | 주요 기능 |
|---|---|
| **듀얼 덱 믹싱** | Deck A / B 실시간 3-Band RGB 파형, 오토 BPM/키 감지, SYNC 온/오프, Hot Cue 1-8, Auto Loop, 피치/키락, 부드러운 자동 넘김(Auto-Next) |
| **4채널 모니터링 & 이펙터** | 마스터 스피커 + 헤드폰 PFL(프리리슨) 분리 출력 / Hercules 4CH 원클릭 전환, 에코·리버브·플랜저·게이트·빌드업·롤·브레이크·에코종료, 실시간 EQ 자동 내림(Auto-Sweep) |
| **저작권 프리 내장 효과음 + 커스텀 패드** | 외부 저작권 음원 없이 100% 순수 WebAudio 합성으로 즉시 재생되는 3개 뱅크(`기본`, `시상·건배`, `예능·개그`) + 사용자가 직접 MP3/WAV를 등록하는 `내 효과음` 8패드 |
| **퀵송 1-8 & 건배사 바로재생** | 메인 퀵송 1-8 (`Alt+1~8`, `F2~F9`) 및 전용 `건배사 · 파티 바로재생` 팝업 (`G` 또는 `` ` `` 키 -> `1~8` 즉시 재생) |
| **행사 MC 올인원 도구** | 지정 폴더 전용 **노래맞추기 퀴즈**(MC 정답 미리보기 + TV 스포일러 차단), **조그 룰렛**, **팀 점수판·시한폭탄**, **큐시트**, **댄스배틀**, **대기화면 LIVE VJ + QR 관객 신청곡** |
| **PC + 안드로이드 통합** | Windows 포터블 `data/` 모드(USB 복사 시 설정·폴더 자동 복원), 스마트폰 독립 실행 Android APK(스튜디오 모드 & 큰버튼 모드) 및 PC 원격 제어 지원 |
| **하드웨어 MIDI 컨트롤러** | Hercules Universal DJ Web MIDI / USB 브리지 자동 인식, SHIFT 단축키 가이드, 가상 콘솔 LED 미러 HUD |

---

## 스크린샷 (Screenshots)

### PC 스튜디오 (Windows Desktop)
![PC Studio](docs/screenshots/pc-studio.png)

### 안드로이드 스튜디오 (Android Standalone App)
![Android Studio](docs/screenshots/android-studio.png)

---

## 빠른 시작 (Quick Start)

### 1. PC 포터블 실행 (Release 다운로드)
1. GitHub Releases에서 `IdeaFactory-Mixing-Studio-win32-x64.zip` 압축을 해제합니다.
2. `IdeaFactory Mixing Studio.exe`를 실행합니다.
3. 본인 소유의 음악 파일(MP3/WAV/M4A 등)을 `data/music/` 폴더에 넣거나 앱 우측 상단 `[설정] -> 음악 폴더 추가`에서 지정하면 자동으로 스캔됩니다.
4. `IdeaFactory Mixing Studio-win32-x64` 폴더째로 다른 PC나 USB로 복사해도 `data/config/` 설정이 그대로 유지됩니다.

### 2. 안드로이드 단독 앱 설치 (Android APK)
1. GitHub Releases에서 `IdeaFactory-Mixing-Studio-v1.0.0.apk`를 스마트폰에 설치합니다.
2. 저장소 권한을 허용하면 기기의 `Music` 및 `Download` 폴더 음원이 자동으로 인덱싱됩니다.

---

## 소스 코드로 직접 실행 및 빌드 (Development & Build)

### 요구 사항 (Prerequisites)
- Node.js 18+ (권장 20+)
- Android APK 빌드 시: JDK 17+, Android SDK (Gradle Wrapper 포함)

### PC 개발 서버 / Electron 실행
```bash
cd desktop
npm install
npm start
```

### PC Windows 포터블 EXE 빌드
```bash
cd desktop
npm install
node tools/build_win.js
```
빌드 결과물은 `desktop/dist/IdeaFactory Mixing Studio-win32-x64/`에 생성됩니다.

### Android APK 빌드
```bash
cd desktop
node tools/sync_android_assets.js
cd ../android
./gradlew assembleDebug --no-daemon
```
빌드된 APK는 `android/app/build/outputs/apk/debug/app-debug.apk`에 생성됩니다.

---

## 저작권 및 음원 안내 (Audio & Copyright Notice)

- 본 오픈소스 배포판에는 제3자 저작권 음악 파일이나 방송/유튜브 효과음 클립이 일절 포함되어 있지 않습니다.
- 내장된 모든 효과음(에어혼, 박수갈채, 함성, 팡파레, 두구두구, 딩동댕, 땡, 건배 짠 등)은 100% WebAudio API 실시간 절차적 합성(Procedural Synthesis)으로 생성됩니다.
- 사용자는 본인이 적법하게 보유한 로컬 음악 파일 및 효과음 MP3/WAV를 폴더 또는 `[내 효과음]` 탭에 직접 추가하여 사용할 수 있습니다.

---

## 라이선스 (License)

본 프로젝트는 **MIT License**로 배포됩니다. 자세한 내용은 [LICENSE](LICENSE) 파일을 참고하세요.

---

## Made by 아이디어팩토리 (IDEA FACTORY)

프리미엄 기업·브랜드 반응형 홈페이지 제작, 아임웹 이전, Cloudflare 무료 SSL 구축, 행사·업무용 맞춤형 웹/앱/데스크톱 프로그램 개발이 필요하신가요?

- **공식 홈페이지**: [https://www.idea-factory.co.kr/](https://www.idea-factory.co.kr/)
- **카카오톡 무료 상담**: [https://pf.kakao.com/_NNRdn](https://pf.kakao.com/_NNRdn)
- **문의 이메일**: ideafactory86@naver.com

> 아이디어팩토리 (IDEA FACTORY) · 대표 장지형 · 사업자등록번호 461-14-02608 · 인천 연수구
