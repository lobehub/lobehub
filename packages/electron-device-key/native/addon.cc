#include <napi.h>

#include <algorithm>
#include <functional>
#include <initializer_list>

#include "DeviceKey.h"
#include "Passkey.h"

using device_key::Bytes;
using device_key::Result;

namespace {

enum class Returns { kNothing, kBytes, kText };

class Worker : public Napi::AsyncWorker {
 public:
  Worker(Napi::Env env, Returns returns, std::function<Result()> work)
      : Napi::AsyncWorker(env),
        deferred_(Napi::Promise::Deferred::New(env)),
        returns_(returns),
        work_(std::move(work)) {}

  static Napi::Value Run(Napi::Env env, Returns returns, std::function<Result()> work) {
    auto *worker = new Worker(env, returns, std::move(work));
    Napi::Promise promise = worker->deferred_.Promise();
    worker->Queue();
    return promise;
  }

  void Execute() override { result_ = work_(); }

  void OnOK() override {
    Napi::Env env = Env();
    Napi::HandleScope scope(env);
    if (!result_.code.empty()) {
      Napi::Error error = Napi::Error::New(env, result_.message);
      error.Set("code", Napi::String::New(env, result_.code));
      deferred_.Reject(error.Value());
      return;
    }
    const Bytes &data = result_.data;
    switch (returns_) {
      case Returns::kNothing:
        deferred_.Resolve(env.Undefined());
        return;
      case Returns::kBytes:
        deferred_.Resolve(Napi::Buffer<uint8_t>::Copy(env, data.data(), data.size()));
        return;
      case Returns::kText:
        deferred_.Resolve(
            Napi::String::New(env, reinterpret_cast<const char *>(data.data()), data.size()));
        return;
    }
  }

 private:
  Napi::Promise::Deferred deferred_;
  Returns returns_;
  std::function<Result()> work_;
  Result result_;
};

std::string Text(const Napi::CallbackInfo &info, size_t index) {
  return info[index].As<Napi::String>().Utf8Value();
}

// The wrapper's types are the contract; this only keeps a wrong call from crashing the app.
// `lengths` are those allowed for the bytes that follow the strings.
bool Check(const Napi::CallbackInfo &info, size_t strings,
           std::initializer_list<size_t> lengths = {}) {
  const bool bytes = lengths.size() > 0;
  bool valid = info.Length() >= strings + (bytes ? 1 : 0);
  for (size_t i = 0; valid && i < strings; i++) valid = info[i].IsString();
  if (valid && bytes)
    valid = info[strings].IsTypedArray() &&
            info[strings].As<Napi::TypedArray>().TypedArrayType() == napi_uint8_array &&
            std::find(lengths.begin(), lengths.end(),
                      info[strings].As<Napi::TypedArray>().ByteLength()) != lengths.end();
  if (!valid) Napi::TypeError::New(info.Env(), "Invalid arguments").ThrowAsJavaScriptException();
  return valid;
}

Napi::Value CreateKey(const Napi::CallbackInfo &info) {
  if (!Check(info, 2)) return info.Env().Undefined();
  return Worker::Run(info.Env(), Returns::kBytes, [backend = Text(info, 0), id = Text(info, 1)] {
    return device_key::CreateKey(backend, id);
  });
}

Napi::Value SignDigest(const Napi::CallbackInfo &info) {
  if (!Check(info, 2, {32})) return info.Env().Undefined();
  auto array = info[2].As<Napi::Uint8Array>();
  return Worker::Run(info.Env(), Returns::kBytes,
                     [backend = Text(info, 0), id = Text(info, 1),
                      digest = Bytes(array.Data(), array.Data() + array.ByteLength())] {
                       return device_key::SignDigest(backend, id, digest);
                     });
}

Napi::Value CreateAgreementKey(const Napi::CallbackInfo &info) {
  if (!Check(info, 2)) return info.Env().Undefined();
  return Worker::Run(info.Env(), Returns::kBytes, [backend = Text(info, 0), id = Text(info, 1)] {
    return device_key::CreateAgreementKey(backend, id);
  });
}

// A point of P-256, or a ciphertext of ML-KEM-768.
Napi::Value Agree(const Napi::CallbackInfo &info) {
  if (!Check(info, 2, {65, 1088})) return info.Env().Undefined();
  auto array = info[2].As<Napi::Uint8Array>();
  return Worker::Run(info.Env(), Returns::kBytes,
                     [backend = Text(info, 0), id = Text(info, 1),
                      peer = Bytes(array.Data(), array.Data() + array.ByteLength())] {
                       return device_key::Agree(backend, id, peer);
                     });
}

Napi::Value DeleteKey(const Napi::CallbackInfo &info) {
  if (!Check(info, 2)) return info.Env().Undefined();
  return Worker::Run(info.Env(), Returns::kNothing, [backend = Text(info, 0), id = Text(info, 1)] {
    return device_key::DeleteKey(backend, id);
  });
}

Napi::Value ReadSecret(const Napi::CallbackInfo &info) {
  if (!Check(info, 1)) return info.Env().Undefined();
  return Worker::Run(info.Env(), Returns::kText,
                     [id = Text(info, 0)] { return device_key::ReadSecret(id); });
}

Napi::Value WriteSecret(const Napi::CallbackInfo &info) {
  if (!Check(info, 2)) return info.Env().Undefined();
  return Worker::Run(info.Env(), Returns::kNothing, [id = Text(info, 0), secret = Text(info, 1)] {
    return device_key::WriteSecret(id, secret);
  });
}

Napi::Value DeleteSecret(const Napi::CallbackInfo &info) {
  if (!Check(info, 1)) return info.Env().Undefined();
  return Worker::Run(info.Env(), Returns::kNothing,
                     [id = Text(info, 0)] { return device_key::DeleteSecret(id); });
}

bool IsBytes(const Napi::Value &value) {
  return value.IsTypedArray() &&
         value.As<Napi::TypedArray>().TypedArrayType() == napi_uint8_array;
}

Bytes ToBytes(const Napi::Value &value) {
  auto array = value.As<Napi::Uint8Array>();
  return Bytes(array.Data(), array.Data() + array.ByteLength());
}

Napi::Value DeriveFromPasskey(const Napi::CallbackInfo &info) {
  const auto invalid = [&info] {
    Napi::TypeError::New(info.Env(), "Invalid arguments").ThrowAsJavaScriptException();
    return info.Env().Undefined();
  };
  if (info.Length() < 1 || !info[0].IsObject()) return invalid();
  auto query = info[0].As<Napi::Object>();
  const Napi::Value window = query.Get("window"), rpId = query.Get("rpId"),
                    ids = query.Get("credentialIds"), clientData = query.Get("clientData"),
                    prfInput = query.Get("prfInput");
  if (!IsBytes(window) || !rpId.IsString() || !ids.IsArray() || !IsBytes(clientData) ||
      !IsBytes(prfInput))
    return invalid();
  device_key::PasskeyQuery asked = {ToBytes(window), rpId.As<Napi::String>().Utf8Value(), {},
                                    ToBytes(clientData), ToBytes(prfInput)};
  auto list = ids.As<Napi::Array>();
  for (uint32_t i = 0; i < list.Length(); i++) {
    const Napi::Value id = list.Get(i);
    if (!IsBytes(id)) return invalid();
    asked.credentialIds.push_back(ToBytes(id));
  }
  return Worker::Run(info.Env(), Returns::kBytes,
                     [asked = std::move(asked)] { return device_key::DeriveFromPasskey(asked); });
}

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("createKey", Napi::Function::New(env, CreateKey));
  exports.Set("signDigest", Napi::Function::New(env, SignDigest));
  exports.Set("createAgreementKey", Napi::Function::New(env, CreateAgreementKey));
  exports.Set("agree", Napi::Function::New(env, Agree));
  exports.Set("deleteKey", Napi::Function::New(env, DeleteKey));
  exports.Set("readSecret", Napi::Function::New(env, ReadSecret));
  exports.Set("writeSecret", Napi::Function::New(env, WriteSecret));
  exports.Set("deleteSecret", Napi::Function::New(env, DeleteSecret));
  exports.Set("deriveFromPasskey", Napi::Function::New(env, DeriveFromPasskey));
  return exports;
}

}  // namespace

NODE_API_MODULE(lobehub_device_key, Init)
