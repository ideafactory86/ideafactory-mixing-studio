# 아이디어팩토리 믹싱 스튜디오 (IdeaFactory Mixing Studio) — Android Free Edition

[![Release](https://img.shields.io/github/v/release/ideafactory86/ideafactory-mixing-studio?label=Android%20APK&color=e11d48)](https://github.com/ideafactory86/ideafactory-mixing-studio/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/ideafactory86/ideafactory-mixing-studio/total?label=Downloads&color=0284c7)](https://github.com/ideafactory86/ideafactory-mixing-studio/releases/latest)
[![Platform](https://img.shields.io/badge/Platform-Android%208.0%2B-10b981)](https://github.com/ideafactory86/ideafactory-mixing-studio/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-f59e0b)](LICENSE)
[![Official Website](https://img.shields.io/badge/Website-idea--factory.co.kr-111827)](https://www.idea-factory.co.kr/)

행사 MC, 레크리에이션 진행자, MT·회식·파티 호스트, DJ를 위해 **아이디어팩토리(IDEA FACTORY)**가 무료로 배포하는 **안드로이드 단독 실행(Standalone APK)** 올인원 DJ 믹싱 & 행사 진행 앱입니다.

> **English Summary**: IdeaFactory Mixing Studio is a free, open-source Android standalone dual-deck DJ mixing & live event MC workstation (native Kotlin WebView + embedded local HTTP/WebSocket studio server). It runs 100% offline with local MP3/WAV/M4A files on your phone, featuring real-time 3-band RGB waveforms, BPM/SYNC, mobile FX & one-tap EQ auto-sweep, 100% copyright-free procedural WebAudio sound effects, custom MP3 pads, and built-in event MC game modes.

### [최신 무료 안드로이드 APK 다운로드 (Releases v1.0.0)](https://github.com/ideafactory86/ideafactory-mixing-studio/releases/latest)

![아이디어팩토리 믹싱 스튜디오 메인 화면](docs/screenshots/android-studio.png)

---

## 실제 앱 화면 미리보기 (Screenshots)

| 듀얼 덱 스튜디오 (RGB 파형 · BPM/SYNC · 라이브러리) | 저작권 프리 내장 효과음 18패드 & 볼륨 조절 |
| :---: | :---: |
| ![Android Dual-Deck Studio](docs/screenshots/android-studio.png) | ![Copyright-Free 18 SFX Pads](docs/screenshots/android-sfx-pads.png) |

| 모바일 이펙터(FX) & 원터치 자동 EQ 내림 | 무료 배포 안내 & 공식 홈페이지 연동 |
| :---: | :---: |
| ![Mobile FX and Auto-EQ Sweep](docs/screenshots/android-fx-eq.png) | ![IdeaFactory Brand Info](docs/screenshots/android-brand-about.png) |

---

## 주요 기능 (Key Features)

| 영역 | 주요 기능 |
|---|---|
| **안드로이드 단독 오프라인 실행** | 별도 PC나 인터넷 연결 없이 스마트폰의 `Music` / `Download` 폴더 음악을 자동 스캔해 즉시 2덱 믹싱 (`스튜디오` 가로 모드 & `큰버튼` 가로/세로 모드 지원) |
| **듀얼 덱 프로 믹싱** | Deck A / B 실시간 3-Band RGB 파형, 오토 BPM/키 감지, SYNC 온/오프, Hot Cue 1-8, Auto Loop, 피치/키락, 부드러운 자동 넘김(Auto-Next) |
| **모바일 이펙터 & 자동 EQ 내림** | 큰 손가락용 FX/EQ 팝업(에코·리버브·플랜저·게이트·빌드업·롤·브레이크·에코종료), 원터치 `전체 EQ 자동내림` / `로우 자동내림` / `부드럽게 원위치` |
| **저작권 프리 내장 효과음 + 커스텀 패드** | 외부 저작권 음원 없이 100% 순수 WebAudio 합성으로 즉시 재생되는 18종 효과음(`에어혼·박수갈채·함성·두구두구·팡파레·건배 짠·짜잔·딩동댕·땡·두둥 충격·호루라기` 등) + 사용자가 직접 MP3를 등록하는 `내 효과음` 8패드 |
| **건배사 & 퀵송 분리 슬롯** | 전용 `건배사 · 파티 바로재생` 팝업(1-8 슬롯) 및 상황별 `퀵송` 1-8 독립 슬롯, 앱 내에서 언제든 자유롭게 교체 가능 |
| **행사 MC 올인원 도구** | 지정 폴더 전용 **노래맞추기 퀴즈**(MC 정답 미리보기 + 스포일러 차단), **조그 룰렛**, **팀 점수판·시한폭탄**, **큐시트**, **댄스배틀**, **대기화면 LIVE VJ + QR 관객 신청곡** |
| **유튜브 앱 빠른 연동** | 공식 유튜브 / 유튜브 뮤직 앱 원터치 열기 및 삼성 멀티윈도우 분할 화면 지원 |

---

## 빠른 설치 및 시작 (Quick Start — Android)

1. [GitHub Releases v1.0.0](https://github.com/ideafactory86/ideafactory-mixing-studio/releases/tag/v1.0.0)에서 **`IdeaFactory-Mixing-Studio-v1.0.0-android.apk`**를 다운로드하여 안드로이드 스마트폰에 설치합니다.
2. 첫 실행 시 저장소 접근 권한을 허용하면 기기의 `Music` 및 `Download` 폴더 음원이 자동으로 스캔됩니다.
3. 앱 상단 `[퀵송]` 또는 `[메뉴 -> 행사 -> 건배사]`에서 자주 쓰는 곡을 슬롯 1-8에 등록해 바로 재생할 수 있습니다.
4. 상단 `[아이디어팩토리 믹싱 스튜디오]` 로고를 누르면 앱 안내 및 공식 홈페이지 정보를 확인할 수 있습니다.

---

## 소스 코드로 Android APK 직접 빌드 (Development & Build)

### 요구 사항 (Prerequisites)
- Node.js 18+ (웹 자산 동기화용)
- JDK 17+, Android SDK (Gradle Wrapper 포함)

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
